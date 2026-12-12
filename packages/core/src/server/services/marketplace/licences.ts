/**
 * @module services/marketplace/licences.ts
 * @description Licence keys for paid marketplace items. Kept in `<site>/data/licences.json`, not in the
 * database: the settings API and plugins with `options:read:<key>` can read settings, never site files.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createLogger } from '../../logger.js';

export const LICENCE_KEY_PATTERN = /^[A-Za-z0-9-]{10,64}$/;

export type LicensedKind = 'plugin' | 'theme';

export interface StoredLicence {
  key: string;
  /** The marketplace it was entered for: the key is never sent anywhere else. */
  origin: string;
  /** The site name the store activated. */
  site: string;
}

const file = (baseDir: string) => join(baseDir, 'data', 'licences.json');
const id = (kind: LicensedKind, slug: string) => `${kind}:${slug}`;

function readAll(baseDir: string): Record<string, StoredLicence> {
  if (!existsSync(file(baseDir))) return {};
  try {
    const parsed = JSON.parse(readFileSync(file(baseDir), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object') return parsed as Record<string, StoredLicence>;
  } catch {
    // Handled below.
  }
  // Kept aside for the owner to look at; the marketplace carries on without it.
  createLogger().warn({ file: file(baseDir) }, 'The licence file is damaged and was set aside.');
  renameSync(file(baseDir), `${file(baseDir)}.damaged`);
  return {};
}

function writeAll(baseDir: string, licences: Record<string, StoredLicence>): void {
  const target = file(baseDir);
  mkdirSync(dirname(target), { recursive: true });
  // Written aside and renamed, so a crash cannot leave half a file.
  writeFileSync(`${target}.tmp`, `${JSON.stringify(licences, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${target}.tmp`, target);
}

/** The licence for an item, only if it was entered for the marketplace at `registryUrl`. */
export function getLicence(baseDir: string, kind: LicensedKind, slug: string, registryUrl: string): StoredLicence | null {
  const stored = readAll(baseDir)[id(kind, slug)];
  return stored && stored.origin === new URL(registryUrl).origin ? stored : null;
}

export function saveLicence(baseDir: string, kind: LicensedKind, slug: string, licence: StoredLicence): void {
  writeAll(baseDir, { ...readAll(baseDir), [id(kind, slug)]: licence });
}

export function removeStoredLicence(baseDir: string, kind: LicensedKind, slug: string): void {
  const licences = readAll(baseDir);
  delete licences[id(kind, slug)];
  writeAll(baseDir, licences);
}
