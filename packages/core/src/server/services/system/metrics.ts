/**
 * Prometheus text metrics (PERF-HEALTH/OBS). Small and fixed: a handful of series, no per-path or
 * per-user labels, so the number of series stays far below 200 whatever the site does.
 */
import { timingSafeEqual } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';
import { sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { getEnvConfig, getSavedSetting } from '../../config/env.js';
import { backgroundJobs } from '../../db/schema.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { getSiteDir } from '../../config/paths.js';

let eventLoopDelay: IntervalHistogram | null = null;

/** Process samples for the metrics page: CPU time, heap size and event-loop delay. No labels, no paths. */
export function processMetricsSamples(): {
  cpuSecondsTotal: number;
  heapTotalBytes: number;
  eventLoopDelayMeanSeconds: number;
  eventLoopDelayMaxSeconds: number;
} {
  if (!eventLoopDelay) {
    eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
    eventLoopDelay.enable();
  }
  const cpu = process.cpuUsage();
  const mean = eventLoopDelay.mean / 1e9;
  const max = eventLoopDelay.max / 1e9;
  return {
    cpuSecondsTotal: (cpu.user + cpu.system) / 1e6,
    heapTotalBytes: process.memoryUsage().heapTotal,
    eventLoopDelayMeanSeconds: Number.isFinite(mean) ? mean : 0,
    eventLoopDelayMaxSeconds: Number.isFinite(max) ? Math.max(max, Number.isFinite(mean) ? mean : 0) : 0,
  };
}

import { findScanner, requireAvScanner } from '../media/av-scan.js';

const JOB_STATUSES = ['pending', 'running', 'completed', 'failed', 'dead'] as const;

/** Shortest METRICS_TOKEN that turns the endpoint on; shorter is treated as off. */
export const MIN_METRICS_TOKEN_LENGTH = 16;

/** True when the Authorization header carries the configured token. Without a token the endpoint is off. */
export function metricsTokenOk(header: string | undefined, token: string | undefined): boolean {
  if (!token || token.length < MIN_METRICS_TOKEN_LENGTH) return false;
  const given = /^Bearer (.+)$/i.exec(header ?? '')?.[1] ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface MetricsExtra { maintenanceActive?: boolean; jobsPaused?: boolean; backupsDir?: string }

/** Seconds since the newest backup file in `dir`; -1 when there is none. */
export function backupAgeSeconds(dir: string, nowMs: number = Date.now()): number {
  try {
    let newest = 0;
    for (const name of readdirSync(dir)) {
      if (!/\.(db|sqlite|zip|gz)$/i.test(name) && !name.includes('backup')) continue;
      const st = statSync(join(dir, name));
      if (st.isFile()) newest = Math.max(newest, st.mtimeMs);
    }
    return newest ? Math.max(0, Math.round((nowMs - newest) / 1000)) : -1;
  } catch { return -1; }
}

export async function renderMetrics(
  db: MayoDB,
  version: string,
  nowMs: number = Date.now(),
  extraOrEnv: MetricsExtra | string | Record<string, string | undefined> = {},
  env: Record<string, string | undefined> = process.env
): Promise<string> {
  const extra: MetricsExtra = typeof extraOrEnv === 'string' ? { backupsDir: extraOrEnv } : (extraOrEnv as MetricsExtra);
  const backupsDir = extra.backupsDir ?? join(getSiteDir(), 'data', 'backups');
  const lines: string[] = [];
  const add = (name: string, help: string, type: 'gauge' | 'counter', samples: Array<[string, number]>): void => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, value] of samples) lines.push(`${name}${labels} ${value}`);
  };

  let dbUp = 1;
  const counts = new Map<string, number>();
  let oldestPendingSeconds = 0;
  let duePending = 0;
  let querySeconds = 0;
  const queryStart = performance.now();
  try {
    const rows = await execAll<{ status: string; n: number | string }>(
      db.select({ status: backgroundJobs.status, n: sql<number>`count(*)` }).from(backgroundJobs).groupBy(backgroundJobs.status)
    );
    for (const r of rows) counts.set(r.status, Number(r.n));
    const oldest = await execAll<{ runAt: string | null }>(
      db
        .select({ runAt: sql<string | null>`min(${backgroundJobs.runAt})` })
        .from(backgroundJobs)
        .where(sql`${backgroundJobs.status} IN ('pending', 'failed') AND ${backgroundJobs.runAt} <= ${new Date(nowMs).toISOString()}`)
    );
    const t = oldest[0]?.runAt ? Date.parse(oldest[0].runAt.includes('T') ? oldest[0].runAt : `${oldest[0].runAt.replace(' ', 'T')}Z`) : NaN;
    if (Number.isFinite(t)) oldestPendingSeconds = Math.max(0, Math.round((nowMs - t) / 1000));
    const due = await execAll<{ n: number | string }>(
      db
        .select({ n: sql<number>`count(*)` })
        .from(backgroundJobs)
        .where(sql`${backgroundJobs.status} IN ('pending', 'failed') AND ${backgroundJobs.runAt} <= ${new Date(nowMs).toISOString()}`)
    );
    duePending = Number(due[0]?.n ?? 0);
  } catch {
    dbUp = 0;
  } finally {
    querySeconds = Math.max(0, (performance.now() - queryStart) / 1000);
  }

  add('mayo_build_info', 'Mayo version.', 'gauge', [[`{version="${version.replace(/[^0-9A-Za-z.+-]/g, '')}"}`, 1]]);
  add('mayo_up', 'The process answers.', 'gauge', [['', 1]]);
  add('mayo_database_up', '1 when the database answered.', 'gauge', [['', dbUp]]);
  add('mayo_database_query_seconds', 'Time the metrics database queries took.', 'gauge', [['', Number(querySeconds.toFixed(6))]]);
  add('mayo_uptime_seconds', 'Seconds since the process started.', 'gauge', [['', Math.round(process.uptime())]]);
  const mem = process.memoryUsage();
  add('mayo_process_resident_memory_bytes', 'Resident memory of the process.', 'gauge', [['', mem.rss]]);
  // maxrss is kilobytes except on macOS, where it is bytes.
  const maxRss = process.resourceUsage().maxRSS * (process.platform === 'darwin' ? 1 : 1024);
  add('mayo_process_max_resident_memory_bytes', 'Peak resident memory of the process since it started.', 'gauge', [['', maxRss]]);
  add('mayo_process_heap_used_bytes', 'Used V8 heap.', 'gauge', [['', mem.heapUsed]]);
  const proc = processMetricsSamples();
  add('mayo_process_cpu_seconds_total', 'CPU time used by the process, in seconds.', 'counter', [['', proc.cpuSecondsTotal]]);
  add('mayo_process_heap_total_bytes', 'Total V8 heap size.', 'gauge', [['', proc.heapTotalBytes]]);
  add('mayo_event_loop_delay_mean_seconds', 'Mean event-loop delay since metrics were first read.', 'gauge', [['', proc.eventLoopDelayMeanSeconds]]);
  add('mayo_event_loop_delay_max_seconds', 'Longest event-loop delay since metrics were first read.', 'gauge', [['', proc.eventLoopDelayMaxSeconds]]);
  add('mayo_process_external_memory_bytes', 'Memory used by C++ objects bound to JavaScript objects.', 'gauge', [['', mem.external]]);
  add('mayo_process_array_buffers_bytes', 'Memory used by ArrayBuffers and SharedArrayBuffers.', 'gauge', [['', mem.arrayBuffers]]);
  const heap = getHeapStatistics();
  add('mayo_process_heap_limit_bytes', 'V8 heap size limit; the process is stopped when the heap reaches it.', 'gauge', [['', heap.heap_size_limit]]);
  add('mayo_process_heap_available_bytes', 'V8 heap still available before the limit.', 'gauge', [['', heap.total_available_size]]);
  const cpu = process.cpuUsage();
  add('mayo_process_cpu_user_seconds_total', 'User CPU time of the process.', 'counter', [['', cpu.user / 1e6]]);
  add('mayo_process_cpu_system_seconds_total', 'System CPU time of the process.', 'counter', [['', cpu.system / 1e6]]);
  add('mayo_process_active_resources', 'Active handles and requests keeping the process busy.', 'gauge', [['', process.getActiveResourcesInfo().length]]);
  // Memory the process may still take before the host limit; 0/undefined on
  // some hosts falls back to the resident size so the series never vanishes.
  add('mayo_process_available_memory_bytes', 'Memory still available to the process.', 'gauge', [['', process.availableMemory?.() || mem.rss]]);
  add('mayo_process_constrained_memory_bytes', 'Memory limit of the container, 0 when there is none.', 'gauge', [['', process.constrainedMemory() ?? 0]]);
  add('mayo_jobs', 'Background jobs by status.', 'gauge', JOB_STATUSES.map((s) => [`{status="${s}"}`, counts.get(s) ?? 0] as [string, number]));
  add('mayo_jobs_oldest_pending_seconds', 'Age of the oldest due waiting job (pending or failed past its run time).', 'gauge', [['', oldestPendingSeconds]]);
  add('mayo_jobs_due_pending', 'Waiting jobs (pending or failed) whose time has come and that are waiting to run.', 'gauge', [['', duePending]]);
  add('mayo_process_start_time_seconds', 'When this process started, as seconds since the epoch.', 'gauge', [['', Math.round(nowMs / 1000 - process.uptime())]]);
  const cache = publicRouteCache.stats();
  add('mayo_route_cache_entries', 'Cached public pages held by this server.', 'gauge', [['', cache.entries]]);
  add('mayo_route_cache_approx_bytes', 'Rough in-memory size of cached public pages.', 'gauge', [['', cache.approxBytes]]);
  add('mayo_route_cache_hits_total', 'Page-cache hits since start.', 'counter', [['', cache.hits]]);
  add('mayo_route_cache_misses_total', 'Page-cache misses since start.', 'counter', [['', cache.misses]]);
  add('mayo_route_cache_evictions_total', 'Cached pages dropped to stay within the entry limit.', 'counter', [['', cache.evictions]]);
  if (extra.maintenanceActive !== undefined) add('mayo_maintenance_active', '1 while visitors see the maintenance page.', 'gauge', [['', extra.maintenanceActive ? 1 : 0]]);
  if (extra.jobsPaused !== undefined) add('mayo_jobs_paused', '1 while automatic background jobs are paused.', 'gauge', [['', extra.jobsPaused ? 1 : 0]]);
  add('mayo_backup_age_seconds', 'Seconds since the newest backup file; -1 when there is none.', 'gauge', [['', backupAgeSeconds(backupsDir, nowMs)]]);
  const limits = getEnvConfig();
  add('mayo_plugin_active_limit', 'Most plugins that may run at once.', 'gauge', [['', limits.MAYO_MAX_ACTIVE_PLUGINS]]);
  add('mayo_database_slow_query_ms', 'Slow-query log threshold in milliseconds; 0 is off.', 'gauge', [['', limits.DATABASE_LOG_SLOW_MS]]);
  const requireAv = requireAvScanner() || getSavedSetting('MEDIA_REQUIRE_AV') === 'true';
  add('mayo_media_require_av', '1 when uploads are refused without a working antivirus scanner.', 'gauge', [['', requireAv ? 1 : 0]]);
  add('mayo_antivirus_scanner_available', '1 when a clamscan/clamdscan program was found for uploads.', 'gauge', [['', findScanner() ? 1 : 0]]);
  add('mayo_pdf_active_content_allowed', '1 when PDFs with active content are accepted (MAYO_ALLOW_PDF_ACTIONS).', 'gauge', [['', process.env.MAYO_ALLOW_PDF_ACTIONS === '1' ? 1 : 0]]);
  add('mayo_ai_private_urls_allowed', '1 when the AI assistant may call a provider on a private network (MAYO_AI_ALLOW_PRIVATE_URLS).', 'gauge', [['', process.env.MAYO_AI_ALLOW_PRIVATE_URLS === '1' ? 1 : 0]]);
  // Environment-only switches, as 0/1 so a dashboard can tell a diskless or multi-server site from a
  // plain one. Values themselves (above all the cron secret) never appear.
  const on = (value: boolean): Array<[string, number]> => [['', value ? 1 : 0]];
  add('mayo_cron_endpoint_enabled', '1 when the scheduled-jobs web address is on.', 'gauge', on((env.CRON_SECRET ?? '').length >= 16));
  add('mayo_packages_in_database', '1 when added themes and plugins are kept in the database.', 'gauge', on(env.MAYO_PACKAGES_STORE === 'db'));
  add('mayo_packages_readonly', '1 when adding themes and plugins in the admin is refused.', 'gauge', on(env.MAYO_PACKAGES_READONLY === '1'));
  add('mayo_supervised', '1 when this process runs under the update supervisor.', 'gauge', on(env.MAYO_SUPERVISED === '1'));
  add('mayo_shared_state_database', '1 when shared state lives in the database (several servers).', 'gauge', on(env.MAYO_SHARED_STATE === 'db'));
  return `${lines.join('\n')}\n`;
}
