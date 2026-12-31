/**
 * @module services/jobs/job-type-pause.ts
 * @description Pause switch for one kind of background job at a time: while a
 * type is listed, the automatic worker and the signed scheduler address skip
 * it (other kinds keep running, waiting jobs are kept, running jobs finish).
 * Running waiting jobs by hand in the admin still runs them, so held work can
 * be released deliberately. The list is a small file in data/ so it survives
 * restarts and is shared by every process on the same disk. A corrupt file
 * fails open (nothing paused) and is flagged, never wedging the queue.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';

export interface PausedJobType {
  type: string;
  /** ISO time the pause began. */
  since: string;
  reason: string;
}

export interface PausedJobTypesState {
  types: PausedJobType[];
  /** True when the file exists but could not be read as a valid list. */
  corrupt: boolean;
}

export const MAX_PAUSED_JOB_TYPES = 50;
const MAX_REASON_LENGTH = 200;
const JOB_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/;

export function isValidJobTypeName(type: unknown): type is string {
  return typeof type === 'string' && type.length <= 200 && JOB_TYPE_PATTERN.test(type);
}

const pauseFile = (siteDir: string) => join(siteDir, 'data', 'jobs-paused-types.json');

export function getPausedJobTypes(siteDir: string = getSiteDir()): PausedJobTypesState {
  const file = pauseFile(siteDir);
  if (!existsSync(file)) return { types: [], corrupt: false };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { types?: unknown };
    if (!Array.isArray(parsed.types)) return { types: [], corrupt: true };
    const seen = new Set<string>();
    const types: PausedJobType[] = [];
    for (const entry of parsed.types) {
      const e = entry as { type?: unknown; since?: unknown; reason?: unknown };
      if (!isValidJobTypeName(e.type) || seen.has(e.type)) continue;
      seen.add(e.type);
      types.push({
        type: e.type,
        since: typeof e.since === 'string' && !Number.isNaN(Date.parse(e.since)) ? e.since : new Date(0).toISOString(),
        reason: typeof e.reason === 'string' ? e.reason.slice(0, MAX_REASON_LENGTH) : '',
      });
      if (types.length >= MAX_PAUSED_JOB_TYPES) break;
    }
    return { types, corrupt: false };
  } catch {
    return { types: [], corrupt: true };
  }
}

function save(siteDir: string, types: PausedJobType[]): void {
  mkdirSync(join(siteDir, 'data'), { recursive: true });
  writeFileSync(pauseFile(siteDir), `${JSON.stringify({ types }, null, 2)}\n`, 'utf8');
}

/** Pauses one job type. Pausing an already listed type updates its reason. */
export function pauseJobType(
  siteDir: string,
  type: string,
  reason = '',
  now: () => number = Date.now
): PausedJobTypesState {
  if (!isValidJobTypeName(type)) {
    throw new Error('That is not a valid job type name (letters, digits, ":", ".", "_" or "-", starting with a letter or digit).');
  }
  const cleanReason = reason.trim().slice(0, MAX_REASON_LENGTH);
  const { types } = getPausedJobTypes(siteDir);
  const existing = types.find((t) => t.type === type);
  if (existing) {
    existing.reason = cleanReason;
  } else {
    if (types.length >= MAX_PAUSED_JOB_TYPES) {
      throw new Error(`At most ${MAX_PAUSED_JOB_TYPES} job types can be paused at once. Resume one first.`);
    }
    types.push({ type, since: new Date(now()).toISOString(), reason: cleanReason });
  }
  save(siteDir, types);
  return { types, corrupt: false };
}

/** Resumes one job type. Returns false when it was not paused. */
export function resumeJobType(siteDir: string, type: string): boolean {
  const { types } = getPausedJobTypes(siteDir);
  const next = types.filter((t) => t.type !== type);
  if (next.length === types.length) return false;
  save(siteDir, next);
  return true;
}
