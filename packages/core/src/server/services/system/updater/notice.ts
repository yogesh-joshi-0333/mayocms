/**
 * @module services/system/updater/notice.ts
 * @description What the admin dashboard shows about updates: a newer signed release (preferred), the npm registry as a
 * fallback while no signed release feed is reachable, whether this site can update itself, and how the last update ended.
 */

import { getMayoVersion } from '../../../config/version.js';
import { checkForUpdate, type UpdateCheck } from '../system-info.js';
import { checkForRelease, type ReleaseCheck } from './service.js';
import { UpdateError } from './manifest.js';
import { isPackageInstall, readUpdateState } from './updater.js';
import { supportStatus, type SupportStatus } from '../support-status.js';

export interface UpdateNotice {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  changelogUrl?: string;
  /** Release notes of the newer version (signed release only). */
  notes?: string;
  source: 'release' | 'npm';
  /** True when this folder is an npm install that `mayo update` can update. */
  canUpdateInPlace: boolean;
  /** True when Mayo runs under the supervisor, so it restarts and recovers by itself. */
  supervised: boolean;
  note?: string;
  /** How the most recent update ended, when that is worth telling an admin. */
  lastUpdate?: { status: 'pending-health' | 'rolled-back' | 'failed'; from?: string; to?: string; message?: string };
  /** Whether the running version still gets security fixes (task 197); computed locally, works offline. */
  support: SupportStatus;
}

export interface NoticeDeps {
  checkRelease?: (options: { currentVersion: string }) => Promise<ReleaseCheck>;
  checkNpm?: () => Promise<UpdateCheck>;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
}

const OK_TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_TTL_MS = 15 * 60 * 1000;
let cache: { key: string; expiresAt: number; value: Omit<UpdateNotice, 'canUpdateInPlace' | 'supervised' | 'lastUpdate' | 'support'> } | null = null;

export function resetUpdateNoticeCache(): void {
  cache = null;
}

const CHANGELOG_URL = 'https://github.com/yogesh-joshi-0333/mayocms/blob/main/CHANGELOG.md';

async function lookup(deps: NoticeDeps, current: string) {
  try {
    const r = await (deps.checkRelease ?? checkForRelease)({ currentVersion: current });
    if (r.status === 'available') {
      return { value: { current, latest: r.manifest.version, updateAvailable: true, notes: r.manifest.notes, changelogUrl: CHANGELOG_URL, source: 'release' as const }, ttl: OK_TTL_MS };
    }
    return { value: { current, latest: current, updateAvailable: false, source: 'release' as const }, ttl: OK_TTL_MS };
  } catch (err) {
    // A bad signature is not "no feed": say so, and never fall back to trusting something else.
    if (err instanceof UpdateError && (err.code === 'BAD_SIGNATURE' || err.code === 'NODE_TOO_OLD')) {
      return { value: { current, latest: null, updateAvailable: false, source: 'release' as const, note: err.message }, ttl: OK_TTL_MS };
    }
  }
  const npm = await (deps.checkNpm ?? checkForUpdate)();
  return {
    value: {
      current, latest: npm.latest, updateAvailable: npm.updateAvailable, source: 'npm' as const,
      ...(npm.changelogUrl ? { changelogUrl: npm.changelogUrl } : {}), ...(npm.note ? { note: npm.note } : {}),
    },
    ttl: npm.latest === null ? FAIL_TTL_MS : OK_TTL_MS,
  };
}

export async function getUpdateNotice(siteDir: string, deps: NoticeDeps = {}): Promise<UpdateNotice> {
  const now = deps.now ?? Date.now;
  const current = getMayoVersion();
  if (!cache || cache.key !== current || cache.expiresAt <= now()) {
    const found = await lookup(deps, current);
    cache = { key: current, expiresAt: now() + found.ttl, value: found.value };
  }
  const state = readUpdateState(siteDir);
  const lastUpdate =
    state.status === 'pending-health' || state.status === 'rolled-back' || state.status === 'failed'
      ? { status: state.status, from: state.from, to: state.to, message: state.message }
      : undefined;
  return { ...cache.value, canUpdateInPlace: isPackageInstall(siteDir), supervised: (deps.env ?? process.env).MAYO_SUPERVISED === '1', support: supportStatus(current, new Date(now())), ...(lastUpdate ? { lastUpdate } : {}) };
}
