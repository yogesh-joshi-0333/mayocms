/**
 * @module services/plugins/plugin-schedules.ts
 * @description Plugin schedules (Plugin Platform v2, P1-9), like WordPress cron:
 * `ctx.schedules.every('cleanup', '1h', handler)` (permission `schedules`).
 *
 * Runs in the Mayo process while the plugin is active, on a fixed set of intervals (5 minutes and
 * up). The last run time is stored (site_settings `plugin_schedule:<slug>/<name>`), so a restart
 * keeps the cadence instead of running everything at boot. A run never overlaps the previous one;
 * each call has the usual plugin time limit and failure counting.
 *
 * One-off jobs (R2 item 6: renewals, drip content, abandoned-cart mail): `ctx.schedules.on(name,
 * handler)` + `ctx.schedules.at(name, when, data)` / `cancel(id)`. Jobs are stored in site_settings
 * (`plugin_job:<slug>/<id>`), survive restarts, wait while the plugin is off, run once when due
 * (checked every minute) and are retried with a growing delay when the handler throws.
 *
 * Several servers on one database (scan C8): a server claims a job or a timer run with a
 * compare-and-swap on the stored row before running it, so each runs on one server only.
 */

import { randomUUID } from 'node:crypto';
import { and, eq, like } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet, execRun, execUpdateReturning } from '../../db/async-adapter.js';
import { pluginEngine } from './plugin-engine.js';

export const SCHEDULE_INTERVALS: Record<string, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};
export const SCHEDULE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_PER_PLUGIN = 10;

interface Running {
  plugin: string;
  name: string;
  everyMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  busy: boolean;
}

const GLOBAL_KEY = '__mayo_plugin_schedules__';
const g = globalThis as unknown as Record<string, Map<string, Running> | undefined>;
const schedules: Map<string, Running> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, Running>());

export const scheduleFilterName = (plugin: string, name: string) => `plugin_schedule:${plugin}/${name}`;
const settingKey = (plugin: string, name: string) => `plugin_schedule:${plugin}/${name}`;

/** Validates a schedule declared at activation; returns an error message or null. */
export function checkSchedule(plugin: string, name: unknown, every: unknown): string | null {
  if (typeof name !== 'string' || !SCHEDULE_NAME.test(name)) return `Invalid schedule name "${String(name)}".`;
  if (typeof every !== 'string' || !(every in SCHEDULE_INTERVALS)) {
    return `Schedule "${name}": "every" must be one of ${Object.keys(SCHEDULE_INTERVALS).join(', ')}.`;
  }
  const count = [...schedules.values()].filter((s) => s.plugin === plugin && s.name !== name).length;
  if (count >= MAX_PER_PLUGIN) return `At most ${MAX_PER_PLUGIN} schedules per plugin.`;
  return null;
}

/**
 * Compare-and-swap on one site_settings row: writes `next` only if the row still holds `prev`
 * (`null` = the row must not exist yet). True when this call won.
 */
async function swapSetting(key: string, prev: string | null, next: string): Promise<boolean> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const updatedAt = new Date().toISOString();
  if (prev === null) {
    await execRun(db.insert(siteSettings).values({ key, value: next, isPublic: false, updatedAt }).onConflictDoNothing());
    const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, key)));
    return row?.value === next;
  }
  const won = await execUpdateReturning(
    db.update(siteSettings).set({ value: next, updatedAt }).where(and(eq(siteSettings.key, key), eq(siteSettings.value, prev))),
    () => db.select({ key: siteSettings.key }).from(siteSettings).where(and(eq(siteSettings.key, key), eq(siteSettings.value, next)))
  );
  return won !== undefined;
}

/** A timer run: false when another server ran this schedule in the last half interval or won the claim. */
async function claimScheduleRun(plugin: string, name: string, everyMs: number, at: Date): Promise<boolean> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, settingKey(plugin, name))));
  const last = Date.parse(row?.value ?? '');
  if (Number.isFinite(last) && at.getTime() - last < everyMs / 2) return false;
  return swapSetting(settingKey(plugin, name), row?.value ?? null, at.toISOString());
}

async function lastRun(plugin: string, name: string): Promise<number> {
  try {
    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, settingKey(plugin, name))));
    const t = Date.parse(row?.value ?? '');
    return Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}

async function saveRun(plugin: string, name: string, at: Date): Promise<void> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const key = settingKey(plugin, name);
  const value = at.toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: value }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: value } })
  );
}

/**
 * Runs one schedule now (also used by tests). Skips if the previous run is still going. With
 * `claim` (the timer), it also skips when another server already ran it (scan C8).
 */
export async function runSchedule(plugin: string, name: string, opts: { claim?: boolean } = {}): Promise<boolean> {
  const s = schedules.get(`${plugin}/${name}`);
  if (!s || s.busy) return false;
  s.busy = true;
  const at = new Date();
  try {
    if (opts.claim) {
      if (!(await claimScheduleRun(plugin, name, s.everyMs, at).catch(() => false))) return false;
    } else {
      await saveRun(plugin, name, at).catch(() => undefined);
    }
    await pluginEngine.filters.apply(scheduleFilterName(plugin, name), null, { name, scheduledAt: at.toISOString() });
    return true;
  } catch {
    return false;
  } finally {
    s.busy = false;
  }
}

function arm(s: Running, delayMs: number): void {
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    void runSchedule(s.plugin, s.name, { claim: true }).finally(() => {
      if (schedules.get(`${s.plugin}/${s.name}`) === s) arm(s, s.everyMs);
    });
  }, Math.max(1_000, delayMs));
  // Never keeps the process (or a test run) alive on its own.
  s.timer.unref?.();
}

/** Starts (or restarts) a schedule; the first run waits for the rest of the interval since the last run. */
export async function startSchedule(plugin: string, name: string, every: string): Promise<void> {
  const everyMs = SCHEDULE_INTERVALS[every]!;
  const key = `${plugin}/${name}`;
  const existing = schedules.get(key);
  if (existing?.timer) clearTimeout(existing.timer);
  const s: Running = { plugin, name, everyMs, timer: null, busy: false };
  schedules.set(key, s);
  const since = Date.now() - (await lastRun(plugin, name));
  arm(s, since >= everyMs ? 5_000 : everyMs - since);
}

export function stopPluginSchedules(plugin: string): void {
  for (const [key, s] of schedules) {
    if (s.plugin !== plugin) continue;
    if (s.timer) clearTimeout(s.timer);
    schedules.delete(key);
  }
  for (const key of jobHandlers) if (key.startsWith(`${plugin}/`)) jobHandlers.delete(key);
}

export function listSchedules(): Array<{ plugin: string; name: string; everyMs: number }> {
  return [...schedules.values()].map(({ plugin, name, everyMs }) => ({ plugin, name, everyMs }));
}

// ---- One-off jobs -------------------------------------------------------------------------------

export const MAX_JOBS_PER_PLUGIN = 1000;
export const MAX_JOB_DATA = 8 * 1024;
export const MAX_JOB_DELAY_MS = 366 * 24 * 60 * 60_000;
export const MAX_JOB_ATTEMPTS = 5;
const JOB_POLL_MS = 60_000;
/** A claimed job is due again after this long if its server stopped while running it. */
export const JOB_LEASE_MS = 15 * 60_000;
const JOB_PREFIX = 'plugin_job:';
export const MAX_DEAD_JOBS_PER_PLUGIN = 100;
/** Dead-letter history rows (`plugin_job_dead:<slug>/<id>`): jobs that exhausted MAX_JOB_ATTEMPTS. */
const DEAD_PREFIX = 'plugin_job_dead:';

interface StoredJob {
  name: string;
  runAt: string;
  data: unknown;
  attempts: number;
  createdAt: string;
}

const JOB_KEY = '__mayo_plugin_jobs__';
const gj = globalThis as unknown as Record<string, { handlers: Set<string>; busy: Set<string>; timer: ReturnType<typeof setInterval> | null } | undefined>;
const jobState = gj[JOB_KEY] ?? (gj[JOB_KEY] = { handlers: new Set<string>(), busy: new Set<string>(), timer: null });
const jobHandlers = jobState.handlers;

export const jobFilterName = (plugin: string, name: string) => `plugin_job:${plugin}/${name}`;
const jobKey = (plugin: string, id: string) => `${JOB_PREFIX}${plugin}/${id}`;
/** LIKE pattern for one plugin's jobs (slugs are [a-z0-9-], so no LIKE wildcards inside). */
const jobPattern = (plugin?: string) => `${JOB_PREFIX}${plugin ? `${plugin}/` : ''}%`;

/** Called when a running plugin registers `ctx.schedules.on(name, handler)`; starts the poller. */
export function registerJobHandler(plugin: string, name: string): void {
  jobHandlers.add(`${plugin}/${name}`);
  if (!jobState.timer) {
    jobState.timer = setInterval(() => void runDueJobs().catch(() => undefined), JOB_POLL_MS);
    jobState.timer.unref?.();
  }
}

function parseWhen(when: unknown, now: number): number | null {
  const t = typeof when === 'number' ? when : typeof when === 'string' ? Date.parse(when) : NaN;
  if (!Number.isFinite(t)) return null;
  return Math.max(t, now);
}

/** Queues a one-off job for `plugin`; returns its id. Throws a readable error on bad input. */
export async function scheduleJob(plugin: string, name: unknown, when: unknown, data: unknown): Promise<{ id: string; runAt: string }> {
  if (typeof name !== 'string' || !SCHEDULE_NAME.test(name)) throw new Error(`Invalid job name "${String(name)}".`);
  const now = Date.now();
  const at = parseWhen(when, now);
  if (at === null) throw new Error('Job time must be a date, an ISO date string or a timestamp in milliseconds.');
  if (at - now > MAX_JOB_DELAY_MS) throw new Error('A job can be scheduled at most one year ahead.');
  const json = JSON.stringify(data === undefined ? null : data);
  if (json.length > MAX_JOB_DATA) throw new Error(`Job data is larger than ${MAX_JOB_DATA} bytes.`);
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const pending = await execAll<{ key: string }>(db.select({ key: siteSettings.key }).from(siteSettings).where(like(siteSettings.key, jobPattern(plugin))));
  if (pending.length >= MAX_JOBS_PER_PLUGIN) throw new Error(`At most ${MAX_JOBS_PER_PLUGIN} pending jobs per plugin.`);
  const id = randomUUID();
  const runAt = new Date(at).toISOString();
  const nowIso = new Date(now).toISOString();
  const job: StoredJob = { name, runAt, data: JSON.parse(json), attempts: 0, createdAt: nowIso };
  await execRun(db.insert(siteSettings).values({ key: jobKey(plugin, id), value: JSON.stringify(job), isPublic: false, updatedAt: nowIso }));
  return { id, runAt };
}

/** Removes one of the plugin's own pending jobs; false when there was none. */
export async function cancelJob(plugin: string, id: unknown): Promise<boolean> {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return false;
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const key = jobKey(plugin, id);
  const row = await execGet(db.select({ key: siteSettings.key }).from(siteSettings).where(eq(siteSettings.key, key)));
  if (!row) return false;
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
  return true;
}

/** Pending jobs (admin/tests); without `plugin`, every plugin's. */
export async function listJobs(plugin?: string): Promise<Array<{ plugin: string; id: string; name: string; runAt: string; attempts: number }>> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const rows = await execAll<{ key: string; value: string }>(db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings).where(like(siteSettings.key, jobPattern(plugin))));
  const out: Array<{ plugin: string; id: string; name: string; runAt: string; attempts: number }> = [];
  for (const row of rows) {
    const [slug, id] = row.key.slice(JOB_PREFIX.length).split('/');
    try {
      const job = JSON.parse(row.value) as StoredJob;
      if (slug && id) out.push({ plugin: slug, id, name: job.name, runAt: job.runAt, attempts: job.attempts });
    } catch {
      /* unreadable row: skipped */
    }
  }
  return out.sort((a, b) => a.runAt.localeCompare(b.runAt));
}

export interface DeadJob {
  plugin: string;
  id: string;
  name: string;
  data: unknown;
  attempts: number;
  createdAt: string;
  failedAt: string;
  error: string;
}

/** Jobs of a plugin that failed every attempt, newest first (admin diagnostics). */
export async function listDeadJobs(plugin: string): Promise<DeadJob[]> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const rows = await execAll<{ key: string; value: string }>(
    db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings).where(like(siteSettings.key, `${DEAD_PREFIX}${plugin}/%`))
  );
  const out: DeadJob[] = [];
  for (const row of rows) {
    try {
      const dead = JSON.parse(row.value) as Omit<DeadJob, 'plugin' | 'id'>;
      out.push({ plugin, id: row.key.slice(DEAD_PREFIX.length + plugin.length + 1), ...dead });
    } catch {
      /* unreadable row: skipped */
    }
  }
  return out.sort((a, b) => b.failedAt.localeCompare(a.failedAt));
}

/** Keeps a dead-letter record (newest MAX_DEAD_JOBS_PER_PLUGIN per plugin; oldest pruned). */
async function recordDeadJob(plugin: string, id: string, job: StoredJob, attempts: number, error: string, now: number): Promise<void> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const failedAt = new Date(now).toISOString();
  const record = { name: job.name, data: job.data, attempts, createdAt: job.createdAt, failedAt, error: error.slice(0, 500) };
  await execRun(
    db.insert(siteSettings).values({ key: `${DEAD_PREFIX}${plugin}/${id}`, value: JSON.stringify(record), isPublic: false, updatedAt: failedAt })
  );
  const dead = await listDeadJobs(plugin);
  for (const extra of dead.slice(MAX_DEAD_JOBS_PER_PLUGIN)) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, `${DEAD_PREFIX}${plugin}/${extra.id}`)));
  }
}

export interface DeadJobRecord {
  name: string;
  data: unknown;
  attempts: number;
  createdAt: string;
  failedAt: string;
  error: string;
}

async function readDeadJob(plugin: string, id: string): Promise<DeadJobRecord | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const row = await execGet(
    db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, `${DEAD_PREFIX}${plugin}/${id}`))
  );
  if (!row) return null;
  try {
    const dead = JSON.parse(row.value) as DeadJobRecord;
    return typeof dead.name === 'string' && SCHEDULE_NAME.test(dead.name) ? dead : null;
  } catch {
    return null;
  }
}

/**
 * Queues a dead-letter job again, due now with a fresh attempt count, and
 * clears its dead-letter record. The record is removed only after the new
 * job is stored, so a failure here (e.g. the pending-job quota) keeps it.
 * Returns the new job, or null when there is no such dead-letter record.
 */
export async function retryDeadJob(plugin: string, id: string): Promise<{ id: string; name: string; runAt: string } | null> {
  const dead = await readDeadJob(plugin, id);
  if (!dead) return null;
  const queued = await scheduleJob(plugin, dead.name, Date.now(), dead.data);
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, `${DEAD_PREFIX}${plugin}/${id}`)));
  return { id: queued.id, name: dead.name, runAt: queued.runAt };
}

/** Removes a dead-letter record without re-queueing it; false when there was none. */
export async function discardDeadJob(plugin: string, id: string): Promise<boolean> {
  if (!(await readDeadJob(plugin, id))) return false;
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, `${DEAD_PREFIX}${plugin}/${id}`)));
  return true;
}

/** Drops every job of a plugin (plugin deleted). */
export async function deletePluginJobs(plugin: string): Promise<void> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(like(siteSettings.key, jobPattern(plugin))));
  await execRun(db.delete(siteSettings).where(like(siteSettings.key, `${DEAD_PREFIX}${plugin}/%`)));
}

/**
 * Runs every due job whose plugin is running and handles its name. A job that throws is kept and
 * tried again after 5, 10, 20, 40 minutes; after MAX_JOB_ATTEMPTS failures it moves to the
 * dead-letter history (listDeadJobs, shown in plugin diagnostics) instead of vanishing.
 * Before running, a job is claimed in the database (its time moved JOB_LEASE_MS ahead and the
 * attempt counted), so another server skips it and a server that dies mid-run counts as a failure.
 * Returns how many jobs finished.
 */
export async function runDueJobs(now: number = Date.now()): Promise<number> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const rows = await execAll<{ key: string; value: string }>(db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings).where(like(siteSettings.key, jobPattern())));
  let done = 0;
  for (const row of rows) {
    const slug = row.key.slice(JOB_PREFIX.length).split('/')[0] ?? '';
    let job: StoredJob;
    try {
      job = JSON.parse(row.value) as StoredJob;
    } catch {
      continue;
    }
    if (Date.parse(job.runAt) > now || !jobHandlers.has(`${slug}/${job.name}`) || jobState.busy.has(row.key)) continue;
    jobState.busy.add(row.key);
    try {
      const claimed: StoredJob = { ...job, attempts: job.attempts + 1, runAt: new Date(now + JOB_LEASE_MS).toISOString() };
      if (!(await swapSetting(row.key, row.value, JSON.stringify(claimed)))) continue;
      const id = row.key.slice(JOB_PREFIX.length + slug.length + 1);
      const error = await pluginEngine.runLifecycle(jobFilterName(slug, job.name), { id, name: job.name, data: job.data, attempt: job.attempts + 1, runAt: job.runAt });
      if (error === null || job.attempts + 1 >= MAX_JOB_ATTEMPTS) {
        if (error !== null) await recordDeadJob(slug, id, job, job.attempts + 1, error, now);
        await execRun(db.delete(siteSettings).where(eq(siteSettings.key, row.key)));
        if (error === null) done += 1;
      } else {
        const next: StoredJob = { ...job, attempts: job.attempts + 1, runAt: new Date(now + 5 * 60_000 * 2 ** job.attempts).toISOString() };
        const nowIso = new Date(now).toISOString();
        await execRun(db.update(siteSettings).set({ value: JSON.stringify(next), updatedAt: nowIso }).where(eq(siteSettings.key, row.key)));
      }
    } finally {
      jobState.busy.delete(row.key);
    }
  }
  return done;
}
