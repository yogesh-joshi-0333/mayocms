/**
 * @module services/jobs/job-pause.ts
 * @description Pause switch for background jobs: while paused, the automatic
 * worker and the cron endpoint claim no new jobs (a job already running
 * finishes). An admin pressing "run waiting jobs now" still runs them, so
 * pausing is a safe way to hold scheduled work during a migration or an
 * incident without losing the queue. The switch is a small file in data/ so
 * every process on the same disk agrees and it survives restarts. A corrupt
 * file fails open (jobs run, as before this switch existed) but is reported,
 * so site health can warn instead of silently ignoring the owner's intent.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface JobsPauseState {
  paused: boolean;
  /** Epoch ms the pause began, when paused. */
  since: number | null;
  /** Short note the admin left, cleaned; empty when none. */
  reason: string;
  /** The pause file exists but cannot be read as a pause; jobs run. */
  corrupt: boolean;
}

const MAX_REASON = 200;
const pauseFile = (siteDir: string) => join(siteDir, 'data', 'jobs-paused.json');

const cleanReason = (reason: string | undefined): string =>
  (reason ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_REASON);

export function getJobsPauseState(siteDir: string): JobsPauseState {
  let raw: string;
  try {
    raw = readFileSync(pauseFile(siteDir), 'utf8');
  } catch {
    return { paused: false, since: null, reason: '', corrupt: false };
  }
  try {
    const parsed = JSON.parse(raw) as { paused?: unknown; since?: unknown; reason?: unknown };
    if (parsed.paused !== true) return { paused: false, since: null, reason: '', corrupt: true };
    return {
      paused: true,
      since: typeof parsed.since === 'number' && Number.isFinite(parsed.since) ? parsed.since : null,
      reason: cleanReason(typeof parsed.reason === 'string' ? parsed.reason : ''),
      corrupt: false,
    };
  } catch {
    return { paused: false, since: null, reason: '', corrupt: true };
  }
}

export function setJobsPaused(
  siteDir: string,
  paused: boolean,
  reason?: string,
  now: () => number = Date.now,
): JobsPauseState {
  if (!paused) {
    rmSync(pauseFile(siteDir), { force: true });
    return getJobsPauseState(siteDir);
  }
  mkdirSync(join(siteDir, 'data'), { recursive: true });
  writeFileSync(
    pauseFile(siteDir),
    JSON.stringify({ paused: true, since: now(), reason: cleanReason(reason) }),
    { mode: 0o600 },
  );
  return getJobsPauseState(siteDir);
}
