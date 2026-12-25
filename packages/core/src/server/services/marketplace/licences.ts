/**
 * @module services/marketplace/licences.ts
 * @description Licence keys for paid marketplace items. With MAYO_SECRET_KEY set they sit in the `licences` table, sealed
 * with AES-GCM, so every copy of Mayo (and a host with no lasting disk) shares them; the settings API and plugins
 * with `options:read:<key>` read settings, never this table. Without the secret they stay in `<site>/data/licences.json`.
 * Keys found in that file are moved into the table the first time it can be used.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { createLogger } from '../../logger.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from '../ai/secret-box.js';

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
const PURPOSE = 'licence';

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

/** Moves keys from the old file into the table once; the file is then set aside, not deleted. */
async function moveFileKeys(db: MayoDB, baseDir: string): Promise<void> {
  if (!existsSync(file(baseDir))) return;
  const { licences } = schemaFor(db);
  for (const [key, l] of Object.entries(readAll(baseDir))) {
    if (!l?.key || !l.origin) continue;
    const values = { origin: l.origin, site: l.site ?? '', sealedKey: encryptSecret(l.key, PURPOSE), updatedAt: new Date().toISOString() };
    const have = await execGet(db.select({ id: licences.id }).from(licences).where(eq(licences.id, key)));
    if (!have) await execRun(db.insert(licences).values({ id: key, ...values }));
  }
  if (existsSync(file(baseDir))) renameSync(file(baseDir), `${file(baseDir)}.moved`); // a damaged file was set aside already
}

/** The licence for an item, only if it was entered for the marketplace at `registryUrl`. */
export async function getLicence(db: MayoDB, baseDir: string, kind: LicensedKind, slug: string, registryUrl: string): Promise<StoredLicence | null> {
  let stored: StoredLicence | undefined;
  if (secretKeyConfigured()) {
    await moveFileKeys(db, baseDir);
    const { licences } = schemaFor(db);
    const row = await execGet(db.select().from(licences).where(eq(licences.id, id(kind, slug))));
    if (row) {
      try {
        stored = { key: decryptSecret(row.sealedKey, PURPOSE), origin: row.origin, site: row.site };
      } catch {
        stored = undefined; // MAYO_SECRET_KEY changed: the key must be entered again
      }
    }
  } else {
    stored = readAll(baseDir)[id(kind, slug)];
  }
  return stored && stored.origin === new URL(registryUrl).origin ? stored : null;
}

/** Items with a licence stored for the marketplace at `registryUrl`, as `kind:slug` (no key is read or opened). */
export async function licensedIds(db: MayoDB, baseDir: string, registryUrl: string): Promise<Set<string>> {
  const origin = new URL(registryUrl).origin;
  if (!secretKeyConfigured()) return new Set(Object.entries(readAll(baseDir)).filter(([, l]) => l.origin === origin).map(([k]) => k));
  await moveFileKeys(db, baseDir);
  const { licences } = schemaFor(db);
  return new Set((await execAll(db.select({ id: licences.id, origin: licences.origin }).from(licences))).filter((r) => r.origin === origin).map((r) => r.id));
}

export async function saveLicence(db: MayoDB, baseDir: string, kind: LicensedKind, slug: string, licence: StoredLicence): Promise<void> {
  if (!secretKeyConfigured()) {
    writeAll(baseDir, { ...readAll(baseDir), [id(kind, slug)]: licence });
    return;
  }
  await moveFileKeys(db, baseDir);
  const { licences } = schemaFor(db);
  const values = { origin: licence.origin, site: licence.site, sealedKey: encryptSecret(licence.key, PURPOSE), updatedAt: new Date().toISOString() };
  await execRun(db.insert(licences).values({ id: id(kind, slug), ...values }).onConflictDoUpdate({ target: licences.id, set: values }));
}

export async function removeStoredLicence(db: MayoDB, baseDir: string, kind: LicensedKind, slug: string): Promise<void> {
  const all = readAll(baseDir);
  if (id(kind, slug) in all) {
    delete all[id(kind, slug)];
    writeAll(baseDir, all);
  }
  if (secretKeyConfigured()) {
    const { licences } = schemaFor(db);
    await execRun(db.delete(licences).where(eq(licences.id, id(kind, slug))));
  }
}
