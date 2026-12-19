/**
 * @module services/system/updater/service.ts
 * @description Glue between the release manifest and the update engine: where releases are announced and which keys are
 * trusted, what "is an update available" means, and a one-call `runUpdate` used by the CLI (and later the admin screen).
 */

import type { KeyObject } from 'node:crypto';
import { getTrustedMarketplaceKeys, OFFICIAL_MARKETPLACE_URL, parseMarketplaceKeys } from '../../marketplace/package-signing.js';
import {
  checkManifestForInstall,
  fetchReleaseManifest,
  UpdateError,
  type ReleaseManifest,
} from './manifest.js';
import { applyUpdate, defaultNpmRunner, type NpmRunner } from './updater.js';

/** Where Mayo looks for releases. `MAYO_UPDATE_URL` replaces it (mirrors, tests); then only `MAYO_MARKETPLACE_KEYS` are trusted. */
export const DEFAULT_UPDATE_URL = 'https://mayo.devyogesh.com/api/releases/latest.json';

export function updateSource(env: NodeJS.ProcessEnv = process.env): { url: string; keys: Map<string, KeyObject>; allowLocalHttp: boolean } {
  const configured = env.MAYO_MARKETPLACE_KEYS ?? '';
  const custom = env.MAYO_UPDATE_URL?.trim();
  if (custom) {
    return { url: custom, keys: parseMarketplaceKeys(configured), allowLocalHttp: env.NODE_ENV !== 'production' };
  }
  // The official keys apply to the official release address only.
  return { url: DEFAULT_UPDATE_URL, keys: getTrustedMarketplaceKeys(configured, OFFICIAL_MARKETPLACE_URL), allowLocalHttp: false };
}

export type ReleaseCheck = { status: 'up-to-date'; current: string } | { status: 'available'; current: string; manifest: ReleaseManifest };

export interface CheckOptions {
  currentVersion: string;
  nodeVersion?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

/** Asks for the latest signed release. Throws UpdateError for network, format or signature problems. */
export async function checkForRelease(options: CheckOptions): Promise<ReleaseCheck> {
  const source = updateSource(options.env);
  const manifest = await fetchReleaseManifest(source.url, { fetchFn: options.fetchFn, allowLocalHttp: source.allowLocalHttp });
  try {
    checkManifestForInstall(manifest, { current: options.currentVersion, nodeVersion: options.nodeVersion ?? process.version, keys: source.keys });
  } catch (err) {
    if (err instanceof UpdateError && err.code === 'NOT_NEWER') return { status: 'up-to-date', current: options.currentVersion };
    throw err;
  }
  return { status: 'available', current: options.currentVersion, manifest };
}

export interface RunUpdateOptions extends CheckOptions {
  siteDir: string;
  backupDatabase: () => Promise<{ fileName: string } | null>;
  runNpm?: NpmRunner;
}

/** Check, then install. Resolves with the new version once the files are in place; the caller restarts Mayo. */
export async function runUpdate(options: RunUpdateOptions): Promise<{ status: 'up-to-date' | 'installed'; version: string; snapshotId?: string }> {
  const check = await checkForRelease(options);
  if (check.status === 'up-to-date') return { status: 'up-to-date', version: check.current };
  const { snapshotId } = await applyUpdate({
    siteDir: options.siteDir,
    manifest: check.manifest,
    currentVersion: options.currentVersion,
    runNpm: options.runNpm ?? defaultNpmRunner,
    backupDatabase: options.backupDatabase,
  });
  return { status: 'installed', version: check.manifest.version, snapshotId };
}
