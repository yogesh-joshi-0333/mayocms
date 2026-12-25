/**
 * Prometheus text metrics (PERF-HEALTH/OBS). Small and fixed: a handful of series, no per-path or
 * per-user labels, so the number of series stays far below 200 whatever the site does.
 */
import { timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { backgroundJobs } from '../../db/schema.js';

const JOB_STATUSES = ['pending', 'running', 'completed', 'failed', 'dead'] as const;

/** True when the Authorization header carries the configured token. Without a token the endpoint is off. */
export function metricsTokenOk(header: string | undefined, token: string | undefined): boolean {
  if (!token || token.length < 16) return false;
  const given = /^Bearer (.+)$/i.exec(header ?? '')?.[1] ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function renderMetrics(db: MayoDB, version: string, nowMs: number = Date.now()): Promise<string> {
  const lines: string[] = [];
  const add = (name: string, help: string, type: 'gauge' | 'counter', samples: Array<[string, number]>): void => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, value] of samples) lines.push(`${name}${labels} ${value}`);
  };

  let dbUp = 1;
  const counts = new Map<string, number>();
  let oldestPendingSeconds = 0;
  try {
    const rows = await execAll<{ status: string; n: number | string }>(
      db.select({ status: backgroundJobs.status, n: sql<number>`count(*)` }).from(backgroundJobs).groupBy(backgroundJobs.status)
    );
    for (const r of rows) counts.set(r.status, Number(r.n));
    const oldest = await execAll<{ runAt: string | null }>(
      db
        .select({ runAt: sql<string | null>`min(${backgroundJobs.runAt})` })
        .from(backgroundJobs)
        .where(sql`${backgroundJobs.status} = 'pending'`)
    );
    const t = oldest[0]?.runAt ? Date.parse(oldest[0].runAt.includes('T') ? oldest[0].runAt : `${oldest[0].runAt.replace(' ', 'T')}Z`) : NaN;
    if (Number.isFinite(t)) oldestPendingSeconds = Math.max(0, Math.round((nowMs - t) / 1000));
  } catch {
    dbUp = 0;
  }

  add('mayo_build_info', 'Mayo version.', 'gauge', [[`{version="${version.replace(/[^0-9A-Za-z.+-]/g, '')}"}`, 1]]);
  add('mayo_up', 'The process answers.', 'gauge', [['', 1]]);
  add('mayo_database_up', '1 when the database answered.', 'gauge', [['', dbUp]]);
  add('mayo_uptime_seconds', 'Seconds since the process started.', 'gauge', [['', Math.round(process.uptime())]]);
  const mem = process.memoryUsage();
  add('mayo_process_resident_memory_bytes', 'Resident memory of the process.', 'gauge', [['', mem.rss]]);
  add('mayo_process_heap_used_bytes', 'Used V8 heap.', 'gauge', [['', mem.heapUsed]]);
  add('mayo_jobs', 'Background jobs by status.', 'gauge', JOB_STATUSES.map((s) => [`{status="${s}"}`, counts.get(s) ?? 0] as [string, number]));
  add('mayo_jobs_oldest_pending_seconds', 'Age of the oldest pending job.', 'gauge', [['', oldestPendingSeconds]]);
  return `${lines.join('\n')}\n`;
}
