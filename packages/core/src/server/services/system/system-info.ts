/**
 * @module services/system/system-info.ts
 * @description Installed Mayo version, health details and the "is there a newer Mayo?" check.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { count, eq, sql } from 'drizzle-orm';
import { PACKAGE_DIR } from '../../config/paths.js';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { compareSemver } from '../marketplace/marketplace-service.js';

let cachedVersion: string | null = null;

/** Version of the installed mayocms package. */
export function getMayoVersion(): string {
  cachedVersion ??= (JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string }).version;
  return cachedVersion;
}

export interface HealthReport {
  status: 'healthy' | 'unhealthy';
  version: string;
  nodeVersion: string;
  uptimeSeconds: number;
  database: 'ok' | 'error';
  jobs: { pending: number; failed: number; dead: number } | null;
}

export async function getHealthReport(db: MayoDB): Promise<HealthReport> {
  const { backgroundJobs } = schemaFor(db);
  let database: HealthReport['database'] = 'ok';
  let jobs: HealthReport['jobs'] = null;
  try {
    const countStatus = async (status: 'pending' | 'failed' | 'dead') =>
      Number((await execGet(db.select({ c: count() }).from(backgroundJobs).where(eq(backgroundJobs.status, status))))?.c ?? 0);
    jobs = { pending: await countStatus('pending'), failed: await countStatus('failed'), dead: await countStatus('dead') };
  } catch {
    database = 'error';
  }
  return {
    status: database === 'ok' ? 'healthy' : 'unhealthy',
    version: getMayoVersion(),
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    database,
    jobs,
  };
}

export interface UpdateCheck {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  changelogUrl?: string;
  /** Set when the registry could not be reached or Mayo isn't published yet. */
  note?: string;
}

const REGISTRY_URL = 'https://registry.npmjs.org/mayocms/latest';
const CHANGELOG_URL = 'https://github.com/yogesh-joshi-0333/mayocms/blob/main/CHANGELOG.md';
const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FAILED_CHECK_TTL_MS = 15 * 60 * 1000;
const updateCheckCache = new Map<string, { expiresAt: number; value: UpdateCheck }>();
const inFlightChecks = new Map<string, Promise<UpdateCheck>>();

export function resetUpdateCheckCache(): void {
  updateCheckCache.clear();
  inFlightChecks.clear();
}

/** Asks the npm registry for the latest mayocms version (5 s timeout, cached 24 h, failures 15 min). Never throws. */
export async function checkForUpdate(registryUrl: string = REGISTRY_URL): Promise<UpdateCheck> {
  const cached = updateCheckCache.get(registryUrl);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  // Concurrent dashboard loads share one registry request.
  let pending = inFlightChecks.get(registryUrl);
  if (!pending) {
    pending = fetchUpdateCheck(registryUrl).finally(() => inFlightChecks.delete(registryUrl));
    inFlightChecks.set(registryUrl, pending);
  }
  return pending;
}

async function fetchUpdateCheck(registryUrl: string): Promise<UpdateCheck> {
  const current = getMayoVersion();
  let result: UpdateCheck;
  try {
    const res = await fetch(registryUrl, { signal: AbortSignal.timeout(5000), redirect: 'error' });
    if (res.status === 404) {
      result = { current, latest: null, updateAvailable: false, note: 'mayocms is not published on npm yet.' };
    } else if (!res.ok) {
      result = { current, latest: null, updateAvailable: false, note: `Registry answered ${res.status}.` };
    } else {
      const latest = String(((await res.json()) as { version?: unknown }).version ?? '');
      if (!latest) {
        result = { current, latest: null, updateAvailable: false, note: 'Registry response had no version.' };
      } else {
        const updateAvailable = compareSemver(latest, current) > 0;
        result = {
          current,
          latest,
          updateAvailable,
          ...(updateAvailable ? { changelogUrl: CHANGELOG_URL } : {}),
        };
      }
    }
  } catch {
    result = { current, latest: null, updateAvailable: false, note: 'Could not reach the npm registry.' };
  }

  const ttl = result.latest === null ? FAILED_CHECK_TTL_MS : UPDATE_CACHE_TTL_MS;
  updateCheckCache.set(registryUrl, { expiresAt: Date.now() + ttl, value: result });
  return result;
}
