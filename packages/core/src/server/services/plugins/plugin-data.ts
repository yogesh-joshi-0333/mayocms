/**
 * @module services/plugins/plugin-data.ts
 * @description What a plugin leaves in the site settings and the private files folder: its secrets,
 * options, storage and private files. "Delete data" removes them; without it they stay, and the
 * answer says so. Matching is by the exact slug, so `shop` never touches `shop-pro`.
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { eq, inArray, like, or } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { schemaFor } from '../../db/client.js';
import { execAll, execRun } from '../../db/async-adapter.js';
import { pluginFilesDir } from './plugin-files.js';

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
  return existsSync(dir) ? readdirSync(dir).length : 0;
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

/** Removes the record of approved permissions: a new plugin with the same slug must ask again. */
export async function dropApprovalRecords(db: MayoDB, slug: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  await execRun(db.delete(siteSettings).where(or(eq(siteSettings.key, `plugin_approved_permissions:${slug}`), eq(siteSettings.key, `plugin_permission_notice:${slug}`))!));
}
