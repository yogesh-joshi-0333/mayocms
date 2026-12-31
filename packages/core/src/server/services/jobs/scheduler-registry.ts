/**
 * @module services/jobs/scheduler-registry.ts
 * @description Scheduler registry (task 162): the recurring background tasks
 * that run on a wall-clock schedule in the site time zone (Settings →
 * Reading `timezone`), instead of "every N hours from whenever the server
 * happened to start".
 *
 * Rules:
 * - Cron is the usual 5 fields (minute hour day-of-month month day-of-week),
 *   read in the site time zone. Day-of-month and day-of-week both restricted
 *   means either may match (standard cron).
 * - DST spring-forward: a time that does not exist that day (02:30 in
 *   Europe/Berlin) runs once that day, shifted forward by the gap (03:30).
 * - DST fall-back: a time that happens twice runs once, at the first
 *   occurrence; the repeat is not a second run.
 * - Catch-up: if the server was off across one or more occurrences, the
 *   task runs once when it comes back, not once per missed occurrence.
 * - Each task has at most one waiting scheduled job (`uniqueKey` = task id,
 *   from the jobs exactly-once work). "Run now" queues a separate manual
 *   job and does not move the schedule. Disabling cancels the waiting
 *   scheduled job; re-enabling schedules the next future occurrence (no
 *   catch-up burst for the disabled period).
 * - State (enabled, last scheduled occurrence, last run) lives in
 *   site_settings `scheduler_task:<id>`; no migration.
 *
 * The every-minute `post:publish-due` chain and the interval backup
 * scheduler are not wall-clock tasks and stay as they are.
 */

import { and, eq, inArray } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { backgroundJobs, siteSettings } from '../../db/schema.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { formatSiteDate, isValidTimeZone, siteTimeToIso } from '../../../shared/site-date.js';
import { enqueueJob } from './job-queue.js';

export interface ScheduledTaskDefinition {
  /** Stable id; also the job type and the waiting job's uniqueKey. */
  id: string;
  label: string;
  description: string;
  /** 5-field cron, read in the site time zone. */
  cron: string;
}

export const SCHEDULED_TASKS: ScheduledTaskDefinition[] = [
  {
    id: 'content:trash-purge',
    label: 'Empty old trash',
    description: 'Permanently deletes trashed content past the retention setting.',
    cron: '30 2 * * *',
  },
  {
    id: 'webhook:purge-deliveries',
    label: 'Clean webhook history',
    description: 'Deletes old webhook delivery records.',
    cron: '0 3 * * *',
  },
  {
    id: 'ai:expire-proposals',
    label: 'Expire AI proposals',
    description: 'Marks stale pending AI proposals as expired.',
    cron: '30 3 * * *',
  },
  {
    id: 'marketplace:revocations',
    label: 'Check plugin revocations',
    description: 'Fetches the signed revocation list for installed plugins and themes.',
    cron: '0 4 * * *',
  },
  {
    id: 'notifications:digest',
    label: 'Send notification digests',
    description: 'Emails each person their waiting notification digest.',
    cron: '0 8 * * *',
  },
  {
    id: 'links:check',
    label: 'Check external links',
    description: 'Weekly check for broken external links.',
    cron: '30 3 * * 1',
  },
];

const byId = new Map(SCHEDULED_TASKS.map((t) => [t.id, t]));
export const scheduledTask = (id: string): ScheduledTaskDefinition | undefined => byId.get(id);

// ---- Cron parsing and occurrence maths -------------------------------------

export interface CronFields {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[] | null; // null = *
  months: number[];
  daysOfWeek: number[] | null; // null = *, 0 = Sunday
}

function parseField(text: string, min: number, max: number, name: string): number[] | null {
  if (text === '*') return null;
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Invalid cron ${name} field "${text}".`);
    const step = m[3] === undefined ? 1 : Number(m[3]);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron ${name} step in "${text}".`);
    let lo: number;
    let hi: number;
    if (m[1] === '*') {
      lo = min;
      hi = max;
    } else {
      lo = Number(m[1]);
      hi = m[2] === undefined ? (m[3] === undefined ? lo : max) : Number(m[2]);
    }
    if (lo < min || hi > max || lo > hi) throw new Error(`Cron ${name} value out of range in "${text}".`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  if (out.size === 0) throw new Error(`Invalid cron ${name} field "${text}".`);
  return [...out].sort((a, b) => a - b);
}

/** Parses a 5-field cron expression. Throws a readable error on bad input. */
export function parseCron(expression: string): CronFields {
  const parts = typeof expression === 'string' ? expression.trim().split(/\s+/) : [];
  if (parts.length !== 5) throw new Error(`Cron expression must have 5 fields, got "${String(expression)}".`);
  const range = (values: number[] | null, min: number, max: number) =>
    values ?? Array.from({ length: max - min + 1 }, (_, i) => min + i);
  const dow = parseField(parts[4]!, 0, 7, 'day-of-week');
  return {
    minutes: range(parseField(parts[0]!, 0, 59, 'minute'), 0, 59),
    hours: range(parseField(parts[1]!, 0, 23, 'hour'), 0, 23),
    daysOfMonth: parseField(parts[2]!, 1, 31, 'day-of-month'),
    months: range(parseField(parts[3]!, 1, 12, 'month'), 1, 12),
    daysOfWeek: dow === null ? null : [...new Set(dow.map((d) => d % 7))].sort((a, b) => a - b),
  };
}

const two = (n: number) => String(n).padStart(2, '0');

/**
 * One local wall-clock time in `timeZone` as a UTC instant (ms).
 * Ambiguous (fall-back) times resolve to the first occurrence; nonexistent
 * (spring-forward) times shift forward by the gap, so a daily task still
 * runs once that day.
 */
function localToUtcMs(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const local = `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:00`;
  const iso = siteTimeToIso(local, timeZone);
  let at = Date.parse(iso ?? `${local}Z`);
  // First occurrence wins: an earlier instant showing the same wall time is the real one.
  for (const back of [30 * 60_000, 60 * 60_000, 2 * 60 * 60_000]) {
    const earlier = at - back;
    if (formatSiteDate(earlier, { timezone: timeZone, dateFormat: 'YYYY-MM-DD[T]HH:mm:ss' }) === local) at = earlier;
  }
  return at;
}

function* occurrences(fields: CronFields, timeZone: string, fromMs: number, direction: 1 | -1): Generator<number> {
  // Walk local calendar days from the day containing fromMs; each matching
  // day yields its hour/minute combinations (one instant per wall time, so
  // a repeated fall-back hour can never yield two runs).
  const startDate = formatSiteDate(fromMs, { timezone: timeZone, dateFormat: 'YYYY-MM-DD' });
  const [y, m, d] = startDate.split('-').map(Number) as [number, number, number];
  for (let offset = 0; offset <= 400; offset++) {
    const date = new Date(Date.UTC(y, m - 1, d + direction * offset));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (!fields.months.includes(month)) continue;
    const domMatch = fields.daysOfMonth === null || fields.daysOfMonth.includes(day);
    const dowMatch = fields.daysOfWeek === null || fields.daysOfWeek.includes(date.getUTCDay());
    const dayMatch =
      fields.daysOfMonth !== null && fields.daysOfWeek !== null ? domMatch || dowMatch : domMatch && dowMatch;
    if (!dayMatch) continue;
    const times: number[] = [];
    for (const hour of fields.hours) {
      for (const minute of fields.minutes) times.push(localToUtcMs(year, month, day, hour, minute, timeZone));
    }
    times.sort((a, b) => (a - b) * direction);
    yield* times;
  }
}

const zoneOrUtc = (timeZone: string) => (isValidTimeZone(timeZone) ? timeZone.trim() : 'UTC');

/** First cron occurrence strictly after `afterMs`, as ISO. Read in `timeZone` (unknown zone = UTC). */
export function nextCronRun(expression: string, timeZone: string, afterMs: number): string {
  const fields = parseCron(expression);
  for (const at of occurrences(fields, zoneOrUtc(timeZone), afterMs, 1)) {
    if (at > afterMs) return new Date(at).toISOString();
  }
  throw new Error(`Cron expression "${expression}" has no run in the next 400 days.`);
}

/** Latest cron occurrence at or before `atMs`, as ISO (the catch-up basis). */
export function previousCronRun(expression: string, timeZone: string, atMs: number): string {
  const fields = parseCron(expression);
  for (const at of occurrences(fields, zoneOrUtc(timeZone), atMs, -1)) {
    if (at <= atMs) return new Date(at).toISOString();
  }
  throw new Error(`Cron expression "${expression}" has no run in the last 400 days.`);
}

// ---- Registry state and queueing -------------------------------------------

export interface ScheduledTaskState {
  enabled: boolean;
  /** ISO of the latest occurrence already queued or run (catch-up marker). */
  lastScheduledFor: string | null;
  /** ISO of the last time the task actually ran (scheduled or manual). */
  lastRunAt: string | null;
}

export interface ScheduledTaskStatus extends ScheduledTaskDefinition {
  enabled: boolean;
  timeZone: string;
  /** Next future occurrence in the site zone, or null when disabled. */
  nextRunAt: string | null;
  /** Waiting scheduled job's runAt (may be past = catch-up waiting), if any. */
  queuedRunAt: string | null;
  lastScheduledFor: string | null;
  lastRunAt: string | null;
}

const stateKey = (id: string) => `scheduler_task:${id}`;

export async function getSiteTimeZone(db: MayoDB): Promise<string> {
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'timezone')));
  return row && isValidTimeZone(row.value) ? row.value.trim() : 'UTC';
}

async function readState(db: MayoDB, id: string): Promise<ScheduledTaskState | null> {
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, stateKey(id))));
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<ScheduledTaskState>;
    return {
      enabled: parsed.enabled !== false,
      lastScheduledFor: typeof parsed.lastScheduledFor === 'string' ? parsed.lastScheduledFor : null,
      lastRunAt: typeof parsed.lastRunAt === 'string' ? parsed.lastRunAt : null,
    };
  } catch {
    return null;
  }
}

async function writeState(db: MayoDB, id: string, state: ScheduledTaskState): Promise<void> {
  const value = JSON.stringify(state);
  const updatedAt = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key: stateKey(id), value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt } })
  );
}

async function waitingJob(db: MayoDB, id: string) {
  return execGet(
    db.select().from(backgroundJobs)
      .where(and(eq(backgroundJobs.uniqueKey, id), eq(backgroundJobs.status, 'pending')))
  );
}

async function queueOccurrence(db: MayoDB, def: ScheduledTaskDefinition, scheduledFor: string, runAtMs: number): Promise<void> {
  await enqueueJob(db, {
    type: def.id,
    uniqueKey: def.id,
    payload: { schedulerTask: def.id, scheduledFor },
    runAt: new Date(runAtMs).toISOString(),
  });
}

/**
 * Makes sure every enabled task has exactly one waiting job: the next
 * future occurrence, or one immediate catch-up run when occurrences were
 * missed while the server was off. Safe to call at every start; a waiting
 * job from before a time-zone change is re-queued at the new zone's time.
 */
export async function ensureScheduledTasks(db: MayoDB, nowMs: number = Date.now()): Promise<void> {
  const timeZone = await getSiteTimeZone(db);
  for (const def of SCHEDULED_TASKS) await ensureOne(db, def, timeZone, nowMs);
}

/** Ensures one task's waiting job (same rules as ensureScheduledTasks). */
export async function ensureScheduledTask(db: MayoDB, id: string, nowMs: number = Date.now()): Promise<void> {
  const def = byId.get(id);
  if (def) await ensureOne(db, def, await getSiteTimeZone(db), nowMs);
}

async function ensureOne(db: MayoDB, def: ScheduledTaskDefinition, timeZone: string, nowMs: number): Promise<void> {
  const state = await readState(db, def.id);
  if (state && !state.enabled) {
    const waiting = await waitingJob(db, def.id);
    if (waiting) await execRun(db.delete(backgroundJobs).where(eq(backgroundJobs.id, waiting.id)));
    return;
  }
  const prev = previousCronRun(def.cron, timeZone, nowMs);
  const next = nextCronRun(def.cron, timeZone, nowMs);
  const waiting = await waitingJob(db, def.id);
  if (waiting) {
    // A future waiting job that no longer matches the schedule (site time
    // zone changed) is replaced; a due/past one is the catch-up run.
    let payload: { schedulerTask?: string } = {};
    try {
      payload = JSON.parse(waiting.payloadJson) as { schedulerTask?: string };
    } catch {
      payload = {};
    }
    if (payload.schedulerTask === def.id && Date.parse(waiting.runAt) > nowMs && waiting.runAt !== next) {
      await execRun(db.delete(backgroundJobs).where(eq(backgroundJobs.id, waiting.id)));
      await queueOccurrence(db, def, next, Date.parse(next));
      await writeState(db, def.id, { enabled: true, lastScheduledFor: next, lastRunAt: state?.lastRunAt ?? null });
    }
    return;
  }
  if (state?.lastScheduledFor && state.lastScheduledFor < prev) {
    // Missed while off: run once now for the latest missed occurrence.
    await queueOccurrence(db, def, prev, nowMs);
    await writeState(db, def.id, { enabled: true, lastScheduledFor: prev, lastRunAt: state.lastRunAt });
  } else {
    await queueOccurrence(db, def, next, Date.parse(next));
    await writeState(db, def.id, {
      enabled: true,
      lastScheduledFor: state?.lastScheduledFor && state.lastScheduledFor > next ? state.lastScheduledFor : next,
      lastRunAt: state?.lastRunAt ?? null,
    });
  }
}

/**
 * Called by a task handler when it finishes (success or failure, so one bad
 * run cannot stop the schedule): records the run and queues the next
 * occurrence. A manual run-now job leaves the schedule untouched.
 */
export async function completeScheduledTask(
  db: MayoDB,
  id: string,
  payload: unknown,
  nowMs: number = Date.now()
): Promise<void> {
  const def = byId.get(id);
  if (!def) return;
  const data = (payload ?? {}) as { manual?: boolean; scheduledFor?: string };
  const state = (await readState(db, id)) ?? { enabled: true, lastScheduledFor: null, lastRunAt: null };
  const lastRunAt = new Date(nowMs).toISOString();
  if (data.manual || !state.enabled) {
    await writeState(db, id, { ...state, lastRunAt });
    return;
  }
  const timeZone = await getSiteTimeZone(db);
  // Anchor on the occurrence that just ran so a late/catch-up run still
  // queues the next future one, never a second catch-up for the same slot.
  const anchor = Math.max(nowMs, Date.parse(data.scheduledFor ?? '') || 0);
  const next = nextCronRun(def.cron, timeZone, anchor);
  if (!(await waitingJob(db, id))) await queueOccurrence(db, def, next, Date.parse(next));
  await writeState(db, id, { enabled: true, lastScheduledFor: next, lastRunAt });
}

/** Queues a manual run now. Returns the job id; the schedule itself is unchanged. */
export async function runScheduledTaskNow(db: MayoDB, id: string): Promise<string | null> {
  const def = byId.get(id);
  if (!def) return null;
  const job = await enqueueJob(db, {
    type: def.id,
    uniqueKey: `manual:${def.id}`,
    payload: { schedulerTask: def.id, manual: true },
  });
  return job.id;
}

/** Enables/disables a task. Disabling cancels its waiting scheduled job. */
export async function setScheduledTaskEnabled(
  db: MayoDB,
  id: string,
  enabled: boolean,
  nowMs: number = Date.now()
): Promise<ScheduledTaskStatus | null> {
  const def = byId.get(id);
  if (!def) return null;
  const state = (await readState(db, id)) ?? { enabled: true, lastScheduledFor: null, lastRunAt: null };
  if (!enabled) {
    const waiting = await waitingJob(db, id);
    if (waiting) await execRun(db.delete(backgroundJobs).where(eq(backgroundJobs.id, waiting.id)));
    await writeState(db, id, { ...state, enabled: false });
  } else {
    const timeZone = await getSiteTimeZone(db);
    const next = nextCronRun(def.cron, timeZone, nowMs);
    if (!(await waitingJob(db, id))) await queueOccurrence(db, def, next, Date.parse(next));
    // Baseline = next, so the disabled period never triggers catch-up.
    await writeState(db, id, { enabled: true, lastScheduledFor: next, lastRunAt: state.lastRunAt });
  }
  const all = await listScheduledTasks(db, nowMs);
  return all.find((t) => t.id === id) ?? null;
}

/** Every registered task with its schedule, next run and last run (admin UI/API). */
export async function listScheduledTasks(db: MayoDB, nowMs: number = Date.now()): Promise<ScheduledTaskStatus[]> {
  const timeZone = await getSiteTimeZone(db);
  const waiting = await execAll(
    db.select({ uniqueKey: backgroundJobs.uniqueKey, runAt: backgroundJobs.runAt }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.status, 'pending'), inArray(backgroundJobs.uniqueKey, SCHEDULED_TASKS.map((t) => t.id))))
  );
  const queued = new Map(waiting.filter((w) => w.uniqueKey).map((w) => [w.uniqueKey!, w.runAt]));
  const out: ScheduledTaskStatus[] = [];
  for (const def of SCHEDULED_TASKS) {
    const state = await readState(db, def.id);
    const enabled = state?.enabled !== false;
    out.push({
      ...def,
      enabled,
      timeZone,
      nextRunAt: enabled ? nextCronRun(def.cron, timeZone, nowMs) : null,
      queuedRunAt: queued.get(def.id) ?? null,
      lastScheduledFor: state?.lastScheduledFor ?? null,
      lastRunAt: state?.lastRunAt ?? null,
    });
  }
  return out;
}
