/**
 * @module services/system/settings-transfer.ts
 * @description Settings export / import / reset / history / revert (task 159, SET-IO/AUD).
 * An export holds every site setting plus the saved (non-secret) server settings; secrets are
 * never exported or imported. The account guard is the one way a transfer forgets a saved
 * secret: if an import, reset or revert changes the mail/storage account, that account's
 * saved password is forgotten, so it is never sent to a different service (server-settings.ts).
 * An import is validated as a whole before anything is written, and the dry run runs the
 * same validation, so a partly invalid file changes nothing and leaves no history gap.
 * History (the last 20 changes by default, owner setting `settings_history_keep`,
 * each with before/after snapshots) lives in `mayo_ai_settings`
 * under `settings-history`, the same private table as saved server settings, so no settings
 * list or export can read it. Callers record the audit row.
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execRun, execTransaction } from '../../db/async-adapter.js';
import { aiTables } from '../ai/proposals.js';
import { ToolError } from '../ai/tool-registry.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { applyPageCacheSettings } from './ops-settings.js';
import { resetIndexingCache } from '../content/search-visibility.js';
import { SITE_SETTING_ENTRIES, SERVER_SETTING_ENTRIES, type SettingEntry } from './settings-registry.js';
import { exportSavedServerSettings, importSavedServerSettings, replaceSavedServerSettings, validateSavedServerSettingsImport } from './server-settings.js';
import { UpdateSettingsSchema } from './site-settings-schema.js';
import { parseSettingsHistoryKeep } from './settings-history-keep.js';

export interface SettingsExport {
  version: 1;
  exportedAt: string;
  site: Record<string, string | number | boolean>;
  server: Record<string, string>;
  /**
   * Non-secret plugin settings by storage key (`plugin_<slug>_<key>`).
   * Password-type plugin settings live in the secret store, never here, and
   * a key that even looks secret is refused both ways. Absent in older files.
   */
  pluginSettings?: Record<string, string>;
}

export interface SettingsDiffItem {
  scope: 'site' | 'server' | 'plugin';
  key: string;
  from: string | number | boolean | null;
  to: string | number | boolean | null;
}

export interface SettingsHistoryEntry {
  id: string;
  at: string;
  actorId: string | null;
  action: 'import' | 'reset' | 'revert';
  diff: SettingsDiffItem[];
  before: SettingsExport;
  after: SettingsExport;
}

const HISTORY_NAME = 'settings-history';
const siteByField = new Map(SITE_SETTING_ENTRIES.map((e) => [e.apiField!, e]));
const serverByKey = new Map(SERVER_SETTING_ENTRIES.map((e) => [e.key, e]));

const PLUGIN_KEY = /^plugin_[a-z0-9][a-z0-9_-]{0,120}$/;
const SECRET_LOOKING = /(key|secret|token|password|passwd|credential)/i;

/** True for an ordinary plugin setting, which may travel; false for anything that looks like a secret or an approval. */
export const isPlainPluginSetting = (key: string): boolean => PLUGIN_KEY.test(key) && !SECRET_LOOKING.test(key);

/** One plugin setting key/value from a file, or a 422 naming it. */
function validatePluginSetting(key: string, value: unknown): string {
  if (!PLUGIN_KEY.test(key)) throw bad(`"${key}" is not a plugin setting key (plugin_<name>_<setting>).`, key);
  if (SECRET_LOOKING.test(key)) throw bad(`"${key}" looks like a secret and is never exported or imported. Enter it in the plugin settings instead.`, key);
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw bad(`Plugin setting "${key}" must be text, a number or true/false.`, key);
  }
  const text = String(value);
  if (text.length > 5000) throw bad(`Plugin setting "${key}" is too long (at most 5,000 characters).`, key);
  return text;
}

const bad = (message: string, path: string): ToolError =>
  new ToolError('VALIDATION_ERROR', message, 422, false, [{ path, message }]);

/**
 * The site part of a file must pass the same rules as PUT /api/v1/settings
 * (one shared schema), or an import could store values the settings form
 * then refuses to save. Only fields present in the file are kept: zod
 * fills defaults for missing optional fields, and those must not overwrite.
 */
function validateSite(site: SettingsExport['site']): SettingsExport['site'] {
  // A file holds the crawler list as one line of text, as it is stored; the form sends a list.
  const { aiCrawlersBlocked: crawlers } = site;
  const parsed = UpdateSettingsSchema.partial().strict().safeParse(crawlers === undefined
    ? site
    : { ...site, aiCrawlersBlocked: String(crawlers).split(',').map((c) => c.trim()).filter(Boolean) });
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new ToolError('VALIDATION_ERROR', details.map((d) => `${d.path}: ${d.message}`).join('; '), 422, false, details);
  }
  return Object.fromEntries(
    Object.entries(parsed.data).filter(([key]) => key in site).map(([key, value]) => [key, Array.isArray(value) ? value.join(',') : value])
  ) as SettingsExport['site'];
}

const MAX_FILE_KEYS = 500;
const MAX_VALUE_CHARS = 2000;

function coerce(entry: SettingEntry, value: unknown, path: string): string | number | boolean {
  if (entry.type === 'number') {
    // Number(null), Number('') and Number(true) are all finite: a file must carry a real number.
    const n = typeof value === 'number' ? value
      : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n)) throw bad(`${entry.label} (${path}): enter a number.`, path);
    return n;
  }
  if (entry.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return value === 'true';
    throw bad(`${entry.label} (${path}): enter true or false.`, path);
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw bad(`${entry.label} (${path}): enter text.`, path);
  const text = String(value);
  if (text.length > MAX_VALUE_CHARS) throw bad(`${entry.label} (${path}): this value is too long (at most ${MAX_VALUE_CHARS} characters).`, path);
  return text;
}

/** A part of a settings file must be a plain object; null and lists are refused by name, never a crash. */
function filePart(input: Record<string, unknown>, name: 'site' | 'server'): Record<string, unknown> {
  const part = name in input ? input[name] : {};
  if (!part || typeof part !== 'object' || Array.isArray(part)) throw bad(`The "${name}" part of a settings file is an object.`, name);
  if (Object.keys(part).length > MAX_FILE_KEYS) throw bad(`The "${name}" part of this settings file names too many settings.`, name);
  return part as Record<string, unknown>;
}

/**
 * Reads an export file of any known version and returns version 1.
 * Version 0 was a flat map of `site_settings` keys to strings; it migrates to typed site fields.
 * Unknown keys, secret keys and unknown versions are refused by name.
 */
export function migrateSettingsExport(raw: unknown): SettingsExport {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('A settings file is a JSON object.', 'file');
  const input = raw as Record<string, unknown>;
  if (input.version === undefined) {
    if (Object.keys(input).length > MAX_FILE_KEYS) throw bad('This settings file names too many settings.', 'file');
    const site: SettingsExport['site'] = {};
    for (const [key, value] of Object.entries(input)) {
      const entry = SITE_SETTING_ENTRIES.find((e) => e.key === key);
      if (!entry) throw bad(`Unknown setting "${key}" in this settings file.`, key);
      site[entry.apiField!] = coerce(entry, value, key);
    }
    return { version: 1, exportedAt: new Date().toISOString(), site: validateSite(site), server: {} };
  }
  if (input.version !== 1) throw bad(`This settings file is version ${String(input.version)}; this Mayo reads version 1 (and the older flat format).`, 'version');
  for (const key of Object.keys(input)) {
    if (!['version', 'exportedAt', 'site', 'server', 'pluginSettings'].includes(key)) throw bad(`Unknown part "${key}" in this settings file.`, key);
  }
  if (input.exportedAt !== undefined && (typeof input.exportedAt !== 'string' || !Number.isFinite(Date.parse(input.exportedAt)))) {
    throw bad('The "exportedAt" part of a settings file is a date and time.', 'exportedAt');
  }
  const siteIn = filePart(input, 'site');
  const serverIn = filePart(input, 'server');
  const site: SettingsExport['site'] = {};
  for (const [field, value] of Object.entries(siteIn)) {
    const entry = siteByField.get(field);
    if (!entry) throw bad(`Unknown site setting "${field}" in this settings file.`, field);
    site[field] = coerce(entry, value, field);
  }
  const server: Record<string, string> = {};
  for (const [key, value] of Object.entries(serverIn)) {
    const entry = serverByKey.get(key);
    if (!entry) throw bad(`Unknown server setting "${key}" in this settings file.`, key);
    if (entry.secret) throw bad(`"${key}" is a secret and is never imported. Enter it under Settings instead.`, key);
    server[key] = String(coerce({ ...entry, type: 'text' }, value, key));
  }
  let pluginSettings: Record<string, string> | undefined;
  if (input.pluginSettings !== undefined) {
    if (!input.pluginSettings || typeof input.pluginSettings !== 'object' || Array.isArray(input.pluginSettings)) {
      throw bad('The "pluginSettings" part of a settings file is an object.', 'pluginSettings');
    }
    const entries = Object.entries(input.pluginSettings as Record<string, unknown>);
    if (entries.length > 200) throw bad('A settings file holds at most 200 plugin settings.', 'pluginSettings');
    pluginSettings = Object.fromEntries(entries.map(([k, v]) => [k, validatePluginSetting(k, v)]));
  }
  return {
    version: 1,
    exportedAt: typeof input.exportedAt === 'string' ? input.exportedAt : new Date().toISOString(),
    site: validateSite(site),
    server,
    ...(pluginSettings ? { pluginSettings } : {}),
  };
}

async function readSiteValues(db: MayoDB): Promise<SettingsExport['site']> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings));
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const site: SettingsExport['site'] = {};
  for (const entry of SITE_SETTING_ENTRIES) {
    const raw = map.get(entry.key);
    site[entry.apiField!] = raw === undefined ? (entry.default as string | number | boolean) : coerce(entry, raw, entry.apiField!);
  }
  return site;
}

/** The current settings as an export file (secrets excluded). */
async function readPluginSettings(db: MayoDB): Promise<Record<string, string>> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings));
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (!isPlainPluginSetting(row.key)) continue;
    if (Object.keys(out).length >= 200) break;
    out[row.key] = row.value.slice(0, 5000);
  }
  return out;
}

export async function exportSettings(db: MayoDB): Promise<SettingsExport> {
  return {
    version: 1, exportedAt: new Date().toISOString(),
    site: await readSiteValues(db), server: await exportSavedServerSettings(),
    pluginSettings: await readPluginSettings(db),
  };
}

function diffOf(before: SettingsExport, file: SettingsExport, exact: boolean): SettingsDiffItem[] {
  const diff: SettingsDiffItem[] = [];
  for (const [key, to] of Object.entries(file.site)) {
    const from = before.site[key] ?? null;
    if (from !== to) diff.push({ scope: 'site', key, from, to });
  }
  const serverKeys = new Set([...Object.keys(file.server), ...(exact ? Object.keys(before.server) : [])]);
  for (const key of serverKeys) {
    const from = before.server[key] ?? null;
    const to = file.server[key] ?? null;
    if (from !== to) diff.push({ scope: 'server', key, from, to });
  }
  if (file.pluginSettings) {
    const pluginKeys = new Set([...Object.keys(file.pluginSettings), ...(exact ? Object.keys(before.pluginSettings ?? {}) : [])]);
    for (const key of pluginKeys) {
      const from = before.pluginSettings?.[key] ?? null;
      const to = file.pluginSettings[key] ?? null;
      if (from !== to) diff.push({ scope: 'plugin', key, from, to });
    }
  }
  return diff;
}

async function writeSiteValues(db: MayoDB, site: SettingsExport['site']): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const nowIso = new Date().toISOString();
  await execTransaction(db, async (tx) => {
    for (const [field, value] of Object.entries(site)) {
      const entry = siteByField.get(field)!;
      await execRun(tx.insert(siteSettings)
        .values({ key: entry.key, value: String(value), isPublic: entry.public, updatedAt: nowIso })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: String(value), isPublic: entry.public, updatedAt: nowIso } }));
    }
  });
  publicRouteCache.invalidateAll();
  await applyPageCacheSettings(db).catch(() => undefined);
  resetIndexingCache();
}

async function writePluginSettings(
  db: MayoDB, values: Record<string, string>, exact: boolean, before: Record<string, string>
): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const nowIso = new Date().toISOString();
  await execTransaction(db, async (tx) => {
    for (const [key, value] of Object.entries(values)) {
      validatePluginSetting(key, value);
      await execRun(tx.insert(siteSettings)
        .values({ key, value, isPublic: false, updatedAt: nowIso })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt: nowIso } }));
    }
    if (exact) {
      for (const key of Object.keys(before)) {
        if (!(key in values)) await execRun(tx.delete(siteSettings).where(eq(siteSettings.key, key)));
      }
    }
  });
  publicRouteCache.invalidateAll();
}

async function readHistory(): Promise<SettingsHistoryEntry[]> {
  const sql = await aiTables(getDatabase());
  const [row] = await sql.all('SELECT value FROM mayo_ai_settings WHERE name = ?', [HISTORY_NAME]);
  if (!row) return [];
  try {
    const parsed = JSON.parse(String(row.value)) as SettingsHistoryEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function recordHistory(entry: SettingsHistoryEntry): Promise<void> {
  // The limit in effect after the change, so importing a file that lowers it
  // prunes at once and one that raises it keeps more from now on.
  const keep = parseSettingsHistoryKeep(entry.after.site.settingsHistoryKeep as number | undefined);
  const history = [entry, ...(await readHistory())].slice(0, keep);
  const sql = await aiTables(getDatabase());
  await sql.run('DELETE FROM mayo_ai_settings WHERE name = ?', [HISTORY_NAME]);
  await sql.run('INSERT INTO mayo_ai_settings (name, value) VALUES (?, ?)', [HISTORY_NAME, JSON.stringify(history)]);
}

/** History without the snapshots (the admin list); revert uses the stored snapshot. */
export async function listSettingsHistory(): Promise<Array<Omit<SettingsHistoryEntry, 'before' | 'after'>>> {
  return (await readHistory()).map(({ before: _b, after: _a, ...rest }) => rest);
}

/** Drops history entries past the owner's keep limit; returns how many were dropped. Never throws. */
export async function pruneSettingsHistory(keepValue: string | number | undefined | null): Promise<number> {
  try {
    const keep = parseSettingsHistoryKeep(keepValue);
    const history = await readHistory();
    if (history.length <= keep) return 0;
    const sql = await aiTables(getDatabase());
    await sql.run('DELETE FROM mayo_ai_settings WHERE name = ?', [HISTORY_NAME]);
    await sql.run('INSERT INTO mayo_ai_settings (name, value) VALUES (?, ?)', [HISTORY_NAME, JSON.stringify(history.slice(0, keep))]);
    return history.length - keep;
  } catch {
    return 0;
  }
}

async function applySettings(
  db: MayoDB,
  file: SettingsExport,
  action: SettingsHistoryEntry['action'],
  actorId: string | null,
  exact: boolean
): Promise<{ diff: SettingsDiffItem[]; skippedLocked: string[]; historyId: string }> {
  const before = await exportSettings(db);
  const diff = diffOf(before, file, exact);
  // Both halves are validated before either is written, so a refused file changes
  // nothing at all (the site half was checked by migrateSettingsExport/validateSite).
  if (!exact) await validateSavedServerSettingsImport(file.server);
  const { skippedLocked } = exact
    ? await replaceSavedServerSettings(file.server)
    : await importSavedServerSettings(file.server);
  await writeSiteValues(db, file.site);
  if (file.pluginSettings) await writePluginSettings(db, file.pluginSettings, exact, before.pluginSettings ?? {});
  const after = await exportSettings(db);
  const entry: SettingsHistoryEntry = { id: randomUUID(), at: new Date().toISOString(), actorId, action, diff, before, after };
  await recordHistory(entry);
  return { diff, skippedLocked, historyId: entry.id };
}

/**
 * Dry-run diff for an import file; changes nothing. Runs the import's own server
 * validation, so a file the import would refuse is refused here with the same 422.
 */
export async function previewSettingsImport(db: MayoDB, raw: unknown): Promise<{ file: SettingsExport; diff: SettingsDiffItem[] }> {
  const file = migrateSettingsExport(raw);
  await validateSavedServerSettingsImport(file.server);
  return { file, diff: diffOf(await exportSettings(db), file, false) };
}

/** Imports a settings file (merge: settings the file does not name keep their values). */
export async function importSettings(db: MayoDB, raw: unknown, actorId: string | null) {
  return applySettings(db, migrateSettingsExport(raw), 'import', actorId, false);
}

/** Back to defaults: site settings to their registry defaults, saved server values cleared; account secrets are forgotten with their account. */
export async function resetSettings(db: MayoDB, actorId: string | null) {
  const site: SettingsExport['site'] = {};
  for (const entry of SITE_SETTING_ENTRIES) site[entry.apiField!] = entry.default as string | number | boolean;
  return applySettings(db, { version: 1, exportedAt: new Date().toISOString(), site, server: {} }, 'reset', actorId, true);
}

/** Puts back the snapshot taken before one history entry (exact: server values the snapshot lacks are cleared). */
export async function revertSettings(db: MayoDB, historyId: string, actorId: string | null) {
  const entry = (await readHistory()).find((h) => h.id === historyId);
  if (!entry) throw new ToolError('NOT_FOUND', 'There is no such entry in the settings history.', 404);
  return applySettings(db, entry.before, 'revert', actorId, true);
}

/**
 * One history entry in detail: what that change did, and what putting back
 * the snapshot from before it would change against the settings as they are
 * now (the revert preview). Snapshots themselves never leave the server.
 */
export async function getSettingsHistoryDiff(
  db: MayoDB,
  historyId: string,
): Promise<Omit<SettingsHistoryEntry, 'before' | 'after'> & { revertWouldChange: SettingsDiffItem[] }> {
  const entry = (await readHistory()).find((h) => h.id === historyId);
  if (!entry) throw new ToolError('NOT_FOUND', 'There is no such entry in the settings history.', 404);
  const { before, after: _after, ...rest } = entry;
  return { ...rest, revertWouldChange: diffOf(await exportSettings(db), before, true) };
}
