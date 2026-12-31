/**
 * @module services/plugins/plugin-data.ts
 * @description What a plugin leaves in the site settings and the private files folder: its secrets,
 * options, storage and private files. "Delete data" removes them; without it they stay, and the
 * answer says so. Matching is by the exact slug, so `shop` never touches `shop-pro`.
 */

import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { eq, inArray, like, or, sql } from 'drizzle-orm';
import { MayoDB, schemaFor } from '../../db/client.js';

import { execAll, execRun } from '../../db/async-adapter.js';
import { pluginFilesDir } from './plugin-files.js';
import {
  isValidPluginDataKey,
  PLUGIN_OPTION_MAX_BYTES,
  PLUGIN_STORAGE_MAX_KEYS,
  pluginStorageMaxBytes,
} from './plugin-limits.js';
import { plainJson } from './theme-data.js';

export interface PluginDataSummary {
  secrets: number;
  options: number;
  storage: number;
  files: number;
}

async function keysOf(db: MayoDB, slug: string): Promise<{ secrets: string[]; options: string[]; storage: string[] }> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll<{ key: string }>(
    db.select({ key: siteSettings.key }).from(siteSettings).where(or(like(siteSettings.key, 'plugin%'), like(siteSettings.key, 'storage%'))!)
  );
  const legacySecret = `plugin_${slug.replace(/-/g, '_')}_secret_`;
  const secretPrefix = `plugin_secret:${slug}:`;
  const optionPrefix = `plugin_${slug}_`;
  const storagePrefix = `storage_${slug}_`;
  const out = { secrets: [] as string[], options: [] as string[], storage: [] as string[] };
  for (const { key } of rows) {
    if (key.startsWith(secretPrefix) || key.startsWith(legacySecret)) out.secrets.push(key);
    else if (key.startsWith(optionPrefix)) out.options.push(key);
    else if (key.startsWith(storagePrefix)) out.storage.push(key);
  }
  return out;
}

function countFiles(slug: string, siteDir?: string): number {
  const dir = pluginFilesDir(slug, siteDir);
  if (!existsSync(dir)) return 0;
  try {
    return readdirSync(dir).filter((n) => {
      try {
        return lstatSync(join(dir, n)).isFile();
      } catch {
        return false;
      }
    }).length;
  } catch {
    return 0;
  }
}

/** What the plugin has stored, for the answer that names what stays. */
export async function describePluginData(db: MayoDB, slug: string, siteDir?: string): Promise<PluginDataSummary> {
  const keys = await keysOf(db, slug);
  return { secrets: keys.secrets.length, options: keys.options.length, storage: keys.storage.length, files: countFiles(slug, siteDir) };
}

/** Removes the secrets, options, storage and private files of the plugin, and its record of approved permissions. */
export async function deletePluginData(db: MayoDB, slug: string, siteDir?: string): Promise<PluginDataSummary> {
  const summary = await describePluginData(db, slug, siteDir);
  const keys = await keysOf(db, slug);
  const all = [...keys.secrets, ...keys.options, ...keys.storage];
  const { siteSettings } = schemaFor(db);
  for (let i = 0; i < all.length; i += 200) {
    await execRun(db.delete(siteSettings).where(inArray(siteSettings.key, all.slice(i, i + 200))));
  }
  rmSync(pluginFilesDir(slug, siteDir), { recursive: true, force: true });
  return summary;
}

async function upsertSetting(db: MayoDB, key: string, value: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const nowIso = new Date().toISOString();
  await execRun(
    db
      .insert(siteSettings)
      .values({ key, value, isPublic: false, updatedAt: nowIso })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } })
  );
}

/**
 * `ctx.storage.set` with a total quota (Audit 220): one value stays under 1 MB,
 * and all of a plugin's storage together under `MAYO_PLUGIN_STORAGE_MAX_MB`
 * (default 10 MB) in at most `PLUGIN_STORAGE_MAX_KEYS` keys. Replacing a value
 * with a smaller one is always allowed, even when the plugin is already over.
 * Sizes are counted with SQL `length()` (characters on SQLite/PostgreSQL, bytes
 * on MySQL), so the total is approximate for non-ASCII text.
 */
export async function setPluginStorageValue(
  db: MayoDB,
  slug: string,
  key: unknown,
  value: unknown,
  limits: { maxBytes?: number; maxKeys?: number } = {}
): Promise<true> {
  if (!isValidPluginDataKey(key)) throw new Error('storage.set: key must be 1-128 printable characters without spaces.');
  // Only plain JSON is stored: a function, NaN or circular value used to be
  // silently stored as null / dropped keys instead of refused.
  const plain = plainJson(value ?? null, 1024 * 1024);
  if (plain === undefined) throw new Error('storage.set: value must be plain JSON of at most 1 MB.');
  const valStr = JSON.stringify(plain);
  const newBytes = Buffer.byteLength(valStr);
  if (newBytes > 1024 * 1024) throw new Error('Plugin storage 1 MB limit exceeded.');
  const maxBytes = limits.maxBytes ?? pluginStorageMaxBytes();
  const maxKeys = limits.maxKeys ?? PLUGIN_STORAGE_MAX_KEYS;
  const prefix = `storage_${slug}_`;
  const fullKey = `${prefix}${key}`;
  const { siteSettings } = schemaFor(db);
  const rows = await execAll<{ key: string; size: number }>(
    db
      .select({ key: siteSettings.key, size: sql<number>`length(${siteSettings.value})` })
      .from(siteSettings)
      .where(like(siteSettings.key, 'storage%'))
  );
  const own = rows.filter((r) => r.key.startsWith(prefix));
  const old = own.find((r) => r.key === fullKey);
  const totalAfter = own.reduce((sum, r) => sum + Number(r.size ?? 0), 0) - Number(old?.size ?? 0) + newBytes;
  if (!old && own.length >= maxKeys) {
    throw new Error(`storage.set: storage limit reached (${maxKeys} keys per plugin). Delete a key with ctx.storage.delete, or reuse a key.`);
  }
  if (totalAfter > maxBytes && newBytes > Number(old?.size ?? 0)) {
    throw new Error(
      `storage.set: storage limit reached (${Math.round(maxBytes / (1024 * 1024))} MB per plugin; raise it under Settings → Plugins (MAYO_PLUGIN_STORAGE_MAX_MB) if the host has room).`
    );
  }
  await upsertSetting(db, fullKey, valStr);
  return true;
}

/**
 * `ctx.storage.delete`: removes one of the plugin's own storage keys, so a
 * plugin at the key cap can free a key instead of being stuck for good.
 * True when a row was removed, false when the key was not there.
 */
export async function deletePluginStorageValue(db: MayoDB, slug: string, key: unknown): Promise<boolean> {
  // Delete is deliberately looser than set: a legacy key written before the
  // key rule (for example with a space) must still be removable, or a plugin
  // at the key cap could never free it. The full key is built from the
  // plugin's own slug and matched exactly, so this cannot reach other rows.
  if (typeof key !== 'string' || key.length < 1 || key.length > 512 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error('storage.delete: key must be a non-empty string without control characters.');
  }
  const fullKey = `storage_${slug}_${key}`;
  const { siteSettings } = schemaFor(db);
  const existing = await execAll<{ key: string }>(
    db.select({ key: siteSettings.key }).from(siteSettings).where(eq(siteSettings.key, fullKey))
  );
  if (existing.length === 0) return false;
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, fullKey)));
  return true;
}

/**
 * `ctx.options.set`: options are settings, so one value is capped
 * (`PLUGIN_OPTION_MAX_BYTES`) and the key must be a plain data key. Names
 * starting with `secret_` stay refused (they would shadow secret storage).
 */
export async function setPluginOptionValue(db: MayoDB, slug: string, key: unknown, value: unknown): Promise<true> {
  if (!isValidPluginDataKey(key)) throw new Error('options.set: key must be 1-128 printable characters without spaces.');
  if (/^secret_/i.test(key)) throw new Error('Option names cannot start with "secret_".');
  // Options store text (numbers/booleans are written as their text form);
  // an object used to be stored as the literal text "[object Object]".
  if (value !== null && value !== undefined && !['string', 'number', 'boolean'].includes(typeof value)) {
    throw new Error('options.set: value must be text (a string, number or boolean); use ctx.storage for JSON data.');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('options.set: value must be a finite number.');
  const valStr = String(value ?? '');
  if (Buffer.byteLength(valStr) > PLUGIN_OPTION_MAX_BYTES) {
    throw new Error(`options.set: option value is larger than ${PLUGIN_OPTION_MAX_BYTES / 1024} KB. Use ctx.storage or ctx.files for data.`);
  }
  await upsertSetting(db, `plugin_${slug}_${key}`, valStr);
  return true;
}

/** Removes the record of approved permissions: a new plugin with the same slug must ask again. */
export async function dropApprovalRecords(db: MayoDB, slug: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(or(eq(siteSettings.key, `plugin_approved_permissions:${slug}`), eq(siteSettings.key, `plugin_permission_notice:${slug}`))!));
}
