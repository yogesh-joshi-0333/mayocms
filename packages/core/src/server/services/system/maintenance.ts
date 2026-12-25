/**
 * @module maintenance.ts
 * @description Maintenance mode: visitors get a 503 page while an admin works on the site or an update runs.
 * The switch is a small file in data/ so it survives restarts and is shared by every process on the same disk.
 * It is also on by itself while an update or rollback is requested or running (see updater.ts).
 *
 * Related: SERVER-TASKS #7, #104
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readUpdateState } from './updater/updater.js';

export interface MaintenanceState {
  /** True when visitors are being turned away, for either reason below. */
  active: boolean;
  /** The admin switched it on. */
  manual: boolean;
  /** An update or rollback is waiting or running. */
  updating: boolean;
  message: string;
  since?: number;
}

export const DEFAULT_MAINTENANCE_MESSAGE = 'We are making a few improvements and will be back shortly.';
const MAX_MESSAGE = 300;
const UPDATING = ['update-requested', 'rollback-requested', 'installing', 'rolling-back'];
const flagFile = (siteDir: string) => join(siteDir, 'data', 'maintenance.json');

interface Flag {
  enabled: boolean;
  message?: string;
  since?: number;
}

function readFlag(siteDir: string): Flag {
  try {
    const raw = JSON.parse(readFileSync(flagFile(siteDir), 'utf8')) as Flag;
    return raw && raw.enabled === true ? raw : { enabled: false };
  } catch {
    return { enabled: false };
  }
}

export function getMaintenanceState(siteDir: string): MaintenanceState {
  const flag = readFlag(siteDir);
  const updating = UPDATING.includes(readUpdateState(siteDir).status);
  return {
    active: flag.enabled || updating,
    manual: flag.enabled,
    updating,
    message: (flag.message ?? '').trim() || DEFAULT_MAINTENANCE_MESSAGE,
    ...(flag.since ? { since: flag.since } : {}),
  };
}

export function setMaintenance(siteDir: string, enabled: boolean, message?: string, now: () => number = Date.now): MaintenanceState {
  if (!enabled) {
    rmSync(flagFile(siteDir), { force: true });
    return getMaintenanceState(siteDir);
  }
  mkdirSync(join(siteDir, 'data'), { recursive: true });
  const clean = (message ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_MESSAGE);
  writeFileSync(flagFile(siteDir), JSON.stringify({ enabled: true, message: clean, since: now() }), { mode: 0o600 });
  return getMaintenanceState(siteDir);
}
