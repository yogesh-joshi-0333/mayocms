/**
 * Scheduled jobs through a web address (HO4). Hosts with no long-lived process (Vercel, Amplify, Cloud Run,
 * shared Node hosts) call `POST /api/v1/jobs/run` from their scheduler with `Authorization: Bearer <CRON_SECRET>`.
 */
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import type { MayoDB } from '../../db/client.js';

import { getSharedState } from '../shared/shared-state.js';
import { runWorkerCycle } from './job-queue.js';

export const MIN_CRON_SECRET_LENGTH = 16;
const MAX_BAD_TRIES = 10;
const WINDOW_MS = 60_000;

let badTries: number[] = [];
let inFlight: Promise<void> | null = null;

/** True when the header carries the configured secret. Without a secret (16+ characters) the endpoint is off. */
export function cronSecretOk(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return false;
  const given = /^Bearer +(.+)$/i.exec(header ?? '')?.[1] ?? '';
  // Compare hashes so the answer time does not reveal the secret's length.
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

/** Records a failed attempt; true when the caller has made too many in the last minute. */
export function noteBadCronTry(now: number = Date.now()): boolean {
  badTries = badTries.filter((t) => now - t < WINDOW_MS);
  badTries.push(now);
  // A flood must not grow this list (and the filter above) without bound;
  // keeping the newest tries is enough to stay throttled.
  if (badTries.length > 100) badTries = badTries.slice(-100);
  return badTries.length > MAX_BAD_TRIES;
}

export function cronThrottled(now: number = Date.now()): boolean {
  return badTries.filter((t) => now - t < WINDOW_MS).length > MAX_BAD_TRIES;
}

export function resetCronThrottle(): void {
  badTries = [];
}

/** Runs one worker cycle. Calls that overlap in this process share one run; claims are atomic across servers. */
export function runCronCycle(db: MayoDB): Promise<void> {
  if (!inFlight) {
    inFlight = runWorkerCycle(db, true, 'cron').finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

export const OPEN_CRON_INTERVAL_MS = 5 * 60_000;

/**
 * With no CRON_SECRET (the one-click Vercel deploy asks for none) anyone may call the endpoint, so it runs at most once
 * every 5 minutes across all copies of the site (a lease in shared state); other calls get the same answer and do nothing.
 */
export async function openCronMayRun(now: number = Date.now()): Promise<boolean> {
  return getSharedState().acquireLease('cron-open', randomUUID(), OPEN_CRON_INTERVAL_MS, now);
}
