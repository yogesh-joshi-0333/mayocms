/**
 * @module services/marketplace/licences.ts
 * @description Licence keys for paid marketplace items. With MAYO_SECRET_KEY set they sit in the `licences` table, sealed
 * with AES-GCM, so every copy of Mayo (and a host with no lasting disk) shares them; the settings API and plugins
 * with `options:read:<key>` read settings, never this table. Without the secret they stay in `<site>/data/licences.json`.
 * Keys found in that file are moved into the table the first time it can be used.
 */

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
const LICENCE_ID = /^(?:plugin|theme):[a-z0-9-]{1,128}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A stored record this Mayo can trust: a real item id, a key with no controls, and an origin (never a path). */
function validLicence(key: string, value: unknown): StoredLicence | null {
  if (!LICENCE_ID.test(key) || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const l = value as Partial<StoredLicence>;
  if (typeof l.key !== 'string' || l.key.length < 1 || l.key.length > 256 || CONTROL.test(l.key)) return null;
  if (typeof l.origin !== 'string' || l.origin.length > 512) return null;
  try {
    const origin = new URL(l.origin);
    if ((origin.protocol !== 'https:' && origin.protocol !== 'http:') || origin.origin !== l.origin || origin.username || origin.password) return null;
  } catch {
    return null;
  }
  const site = l.site ?? '';
  if (typeof site !== 'string' || site.length > 255 || CONTROL.test(site)) return null;
  return { key: l.key, origin: l.origin, site };
}

function checkLicence(kind: LicensedKind, slug: string, licence: StoredLicence): StoredLicence {
  const checked = validLicence(id(kind, slug), licence);
  if (!checked || (kind !== 'plugin' && kind !== 'theme')) throw new Error('That licence cannot be stored: it needs a plugin or theme slug, a key, and the marketplace origin.');
  return checked;
}

/** Renames aside without overwriting an older copy (rename onto an existing file fails on Windows). */
function setAside(path: string, suffix: string): void {
  let target = `${path}.${suffix}`;
  for (let n = 1; existsSync(target); n++) target = `${path}.${suffix}.${n}`;
  renameSync(path, target);
}

function readAll(baseDir: string): Record<string, StoredLicence> {
  if (!existsSync(file(baseDir))) return {};
  try {
    const parsed = JSON.parse(readFileSync(file(baseDir), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // Damaged entries are ignored, never trusted and never crash the marketplace list.
      const out: Record<string, StoredLicence> = {};
      for (const [key, value] of Object.entries(parsed)) {
        const licence = validLicence(key, value);
        if (licence) out[key] = licence;
      }
      return out;
    }
  } catch {
    // Handled below.
  }
  // Kept aside for the owner to look at; the marketplace carries on without it.
  createLogger().warn({ file: file(baseDir) }, 'The licence file is damaged and was set aside.');
  setAside(file(baseDir), 'damaged');
  return {};
}

function writeAll(baseDir: string, licences: Record<string, StoredLicence>): void {
  const target = file(baseDir);
  mkdirSync(dirname(target), { recursive: true });
  // Written aside under a unique name and renamed, so a crash cannot leave half a file
  // and two writers cannot share one temporary file. Owner-only, even if the file existed before.
  const tmp = `${target}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(licences, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, target);
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows has no POSIX modes; the rename above is what matters there.
  }
}

/** Moves keys from the old file into the table once; the file is then set aside, not deleted. */
async function moveFileKeys(db: MayoDB, baseDir: string): Promise<void> {
  if (!existsSync(file(baseDir))) return;
  const { licences } = schemaFor(db);
  for (const [key, l] of Object.entries(readAll(baseDir))) {
    const values = { origin: l.origin, site: l.site, sealedKey: encryptSecret(l.key, PURPOSE), updatedAt: new Date().toISOString() };
    const have = await execGet(db.select({ id: licences.id }).from(licences).where(eq(licences.id, key)));
    if (!have) await execRun(db.insert(licences).values({ id: key, ...values }));
  }
  if (existsSync(file(baseDir))) setAside(file(baseDir), 'moved'); // a damaged file was set aside already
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
        stored = validLicence(id(kind, slug), { key: decryptSecret(row.sealedKey, PURPOSE), origin: row.origin, site: row.site }) ?? undefined;
      } catch {
        stored = undefined; // MAYO_SECRET_KEY changed: the key must be entered again
      }
    }
  } else {
    stored = readAll(baseDir)[id(kind, slug)];
  }
  let origin: string;
  try {
    origin = new URL(registryUrl).origin;
  } catch {
    return null;
  }
  return stored && stored.origin === origin ? stored : null;
}

/** Items with a licence stored for the marketplace at `registryUrl`, as `kind:slug` (no key is read or opened). */
export async function licensedIds(db: MayoDB, baseDir: string, registryUrl: string): Promise<Set<string>> {
  let origin: string;
  try {
    origin = new URL(registryUrl).origin;
  } catch {
    return new Set();
  }
  if (!secretKeyConfigured()) return new Set(Object.entries(readAll(baseDir)).filter(([, l]) => l.origin === origin).map(([k]) => k));
  await moveFileKeys(db, baseDir);
  const { licences } = schemaFor(db);
  return new Set((await execAll(db.select({ id: licences.id, origin: licences.origin }).from(licences))).filter((r) => r.origin === origin && LICENCE_ID.test(r.id)).map((r) => r.id));
}

export async function saveLicence(db: MayoDB, baseDir: string, kind: LicensedKind, slug: string, licence: StoredLicence): Promise<void> {
  const checked = checkLicence(kind, slug, licence);
  if (!secretKeyConfigured()) {
    writeAll(baseDir, { ...readAll(baseDir), [id(kind, slug)]: checked });
    return;
  }
  await moveFileKeys(db, baseDir);
  const { licences } = schemaFor(db);
  const values = { origin: checked.origin, site: checked.site, sealedKey: encryptSecret(checked.key, PURPOSE), updatedAt: new Date().toISOString() };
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
