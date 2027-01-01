/**
 * @module services/jobs/cron-heartbeat.ts
 * @description Proof that scheduled work is actually being woken up. On a
 * host with no long-lived process the owner's scheduler must call
 * `POST /api/v1/jobs/run`; if that call stops, scheduled posts, emails and
 * backups silently stop too. Each cron call (and, throttled, each worker
 * cycle on a long-lived host) leaves a heartbeat in shared state, so
 * Admin → Tools, Site Health and `mayo cron:status` can say when scheduled
 * work last ran and whether it finished. Only a time and an ok flag are
 * stored — never the cron secret or any address.
 */

import { getSharedState } from '../shared/shared-state.js';

export type HeartbeatSource = 'cron' | 'worker';

export interface Heartbeat {
  at: string;
  ok: boolean;
}

export interface HeartbeatStatus {
  status: 'never' | 'fresh' | 'stale';
  lastRunAt: string | null;
  ageSeconds: number | null;
  /** Whether the last run finished without an error; null when it never ran. */
  ok: boolean | null;
}

/** A scheduler is expected at least every few minutes; an hour of silence is stale. */
export const CRON_STALE_AFTER_MS = 60 * 60 * 1000;
const HEARTBEAT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** The worker cycles every few seconds; one heartbeat write a minute is plenty. */
const WORKER_RECORD_EVERY_MS = 60 * 1000;
const lastRecordedAt: Partial<Record<HeartbeatSource, number>> = {};

export function parseHeartbeat(raw: string | null | undefined): Heartbeat | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { at?: unknown; ok?: unknown };
    if (typeof parsed.at !== 'string' || !Number.isFinite(Date.parse(parsed.at))) return null;
    return { at: new Date(parsed.at).toISOString(), ok: parsed.ok === true };
  } catch {
    return null;
  }
}

/** A heartbeat further than this ahead of now means a moved clock; a small skew is normal. */
export const HEARTBEAT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export function evaluateCronHeartbeat(beat: Heartbeat | null, nowMs: number = Date.now()): HeartbeatStatus {
  if (!beat) return { status: 'never', lastRunAt: null, ageSeconds: null, ok: null };
  const rawAgeMs = nowMs - Date.parse(beat.at);
  // A far-future stamp would read fresh until that date arrives, hiding a
  // scheduler that stopped. It is stale, with no honest age to show.
  if (!Number.isFinite(rawAgeMs) || rawAgeMs < -HEARTBEAT_FUTURE_TOLERANCE_MS) {
    return { status: 'stale', lastRunAt: beat.at, ageSeconds: null, ok: beat.ok };
  }
  const ageMs = Math.max(0, rawAgeMs);
  return {
    status: ageMs > CRON_STALE_AFTER_MS ? 'stale' : 'fresh',
    lastRunAt: beat.at,
    ageSeconds: Math.round(ageMs / 1000),
    ok: beat.ok,
  };
}

/** Leaves a heartbeat. Never throws: proof of running must not break the run. */
export async function recordHeartbeat(source: HeartbeatSource, ok: boolean, nowMs: number = Date.now()): Promise<void> {
  if (source === 'worker' && nowMs - (lastRecordedAt.worker ?? 0) < WORKER_RECORD_EVERY_MS) return;
  lastRecordedAt[source] = nowMs;
  try {
    await getSharedState().put('ops-heartbeat', source, JSON.stringify({ at: new Date(nowMs).toISOString(), ok }), HEARTBEAT_TTL_MS, nowMs);
  } catch {
    // Shared state unavailable: the work itself already happened.
  }
}

export async function readHeartbeat(source: HeartbeatSource): Promise<Heartbeat | null> {
  try {
    return parseHeartbeat(await getSharedState().peek('ops-heartbeat', source));
  } catch {
    return null;
  }
}

export interface CronStatus {
  /** True when CRON_SECRET is long enough for the signed scheduler address to work. The value is never shown. */
  secretConfigured: boolean;
  cron: HeartbeatStatus;
  worker: HeartbeatStatus;
}

export async function cronStatus(secret: string | undefined, nowMs: number = Date.now()): Promise<CronStatus> {
  const [cron, worker] = await Promise.all([readHeartbeat('cron'), readHeartbeat('worker')]);
  return {
    secretConfigured: typeof secret === 'string' && secret.length >= 16,
    cron: evaluateCronHeartbeat(cron, nowMs),
    worker: evaluateCronHeartbeat(worker, nowMs),
  };
}

/** Tests: forget the worker write throttle. */
export function resetHeartbeatThrottle(): void {
  delete lastRecordedAt.worker;
  delete lastRecordedAt.cron;
}
