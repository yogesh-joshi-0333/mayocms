/**
 * @module services/system/settings-transfer.ts
 * @description Settings export / import / reset / history / revert (task 159, SET-IO/AUD).
 * An export holds every site setting plus the saved (non-secret) server settings; secrets are
 * never exported or imported. The account guard is the one way a transfer forgets a saved
 * secret: if an import, reset or revert changes the mail/storage account, that account's
 * saved password is forgotten, so it is never sent to a different service (server-settings.ts).
 * An import is validated as a whole before anything is written, and the dry run runs the
 * same validation, so a partly invalid file changes nothing and leaves no history gap.
 * History (the last 20 changes, each with before/after snapshots) lives in `mayo_ai_settings`
 * under `settings-history`, the same private table as saved server settings, so no settings
 * list or export can read it. Callers record the audit row.
 */

import { randomUUID } from 'node:crypto';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execRun, execTransaction } from '../../db/async-adapter.js';
import { aiTables } from '../ai/proposals.js';
import { ToolError } from '../ai/tool-registry.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { resetIndexingCache } from '../content/search-visibility.js';
import { isValidTimeZone } from '../../../shared/site-date.js';
import { SITE_SETTING_ENTRIES, SERVER_SETTING_ENTRIES, type SettingEntry } from './settings-registry.js';
import { exportSavedServerSettings, importSavedServerSettings, replaceSavedServerSettings, validateSavedServerSettingsImport } from './server-settings.js';

export interface SettingsExport {
  version: 1;
  exportedAt: string;
  site: Record<string, string | number | boolean>;
  server: Record<string, string>;
}

export interface SettingsDiffItem {
  scope: 'site' | 'server';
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
const HISTORY_MAX = 20;
function checked(entry: SettingEntry, value: string | number | boolean, path: string): string | number | boolean {
  const problem = entry.apiField ? SITE_LIMITS[entry.apiField]?.(value) : null;
  if (problem) throw bad(`${entry.label} (${path}): ${problem}.`, path);
  if (typeof value === 'string' && value.length > 500) throw bad(`${entry.label} (${path}): at most 500 characters.`, path);
  return value;
}

const siteByField = new Map(SITE_SETTING_ENTRIES.map((e) => [e.apiField!, e]));
const serverByKey = new Map(SERVER_SETTING_ENTRIES.map((e) => [e.key, e]));

const bad = (message: string, path: string): ToolError =>
  new ToolError('VALIDATION_ERROR', message, 422, false, [{ path, message }]);

const SITE_LIMITS: Record<string, (v: string | number | boolean) => string | null> = {
  siteTitle: (v) => (String(v).trim() && String(v).length <= 100 ? null : 'enter 1 to 100 characters'),
  brandName: (v) => (String(v).trim() && String(v).length <= 100 ? null : 'enter 1 to 100 characters'),
  primaryColor: (v) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? null : 'enter a hex colour like #3b82f6'),
  adminColor: (v) => (/^#[0-9a-fA-F]{6}(,#[0-9a-fA-F]{6})?$/.test(String(v)) ? null : 'enter a hex colour, or two joined by a comma'),
  postsPerPage: (v) => (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 100 ? null : 'enter a whole number from 1 to 100'),
  revisionsPerPost: (v) => (Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 500 ? null : 'enter a whole number from 0 to 500'),
  timezone: (v) => (isValidTimeZone(String(v)) ? null : 'use a time zone name like UTC, Europe/Berlin or Asia/Kolkata'),
};

function coerce(entry: SettingEntry, value: unknown, path: string): string | number | boolean {
  if (entry.type === 'number') {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) throw bad(`${entry.label} (${path}): enter a number.`, path);
    return n;
  }
  if (entry.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return value === 'true';
    throw bad(`${entry.label} (${path}): enter true or false.`, path);
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw bad(`${entry.label} (${path}): enter text.`, path);
  return String(value);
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
    const site: SettingsExport['site'] = {};
    for (const [key, value] of Object.entries(input)) {
      const entry = SITE_SETTING_ENTRIES.find((e) => e.key === key);
      if (!entry) throw bad(`Unknown setting "${key}" in this settings file.`, key);
      site[entry.apiField!] = checked(entry, coerce(entry, value, key), key);
    }
    return { version: 1, exportedAt: new Date().toISOString(), site, server: {} };
  }
  if (input.version !== 1) throw bad(`This settings file is version ${String(input.version)}; this Mayo reads version 1 (and the older flat format).`, 'version');
  for (const key of Object.keys(input)) {
    if (!['version', 'exportedAt', 'site', 'server'].includes(key)) throw bad(`Unknown part "${key}" in this settings file.`, key);
  }
  const siteIn = (input.site ?? {}) as Record<string, unknown>;
  const serverIn = (input.server ?? {}) as Record<string, unknown>;
  if (typeof siteIn !== 'object' || Array.isArray(siteIn)) throw bad('The "site" part of a settings file is an object.', 'site');
  if (typeof serverIn !== 'object' || Array.isArray(serverIn)) throw bad('The "server" part of a settings file is an object.', 'server');
  const site: SettingsExport['site'] = {};
  for (const [field, value] of Object.entries(siteIn)) {
    const entry = siteByField.get(field);
    if (!entry) throw bad(`Unknown site setting "${field}" in this settings file.`, field);
    site[field] = checked(entry, coerce(entry, value, field), field);
  }
  const server: Record<string, string> = {};
  for (const [key, value] of Object.entries(serverIn)) {
    const entry = serverByKey.get(key);
    if (!entry) throw bad(`Unknown server setting "${key}" in this settings file.`, key);
    if (entry.secret) throw bad(`"${key}" is a secret and is never imported. Enter it under Settings instead.`, key);
    server[key] = String(coerce({ ...entry, type: 'text' }, value, key));
  }
  return {
    version: 1,
    exportedAt: typeof input.exportedAt === 'string' ? input.exportedAt : new Date().toISOString(),
    site,
    server,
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
export async function exportSettings(db: MayoDB): Promise<SettingsExport> {
  return { version: 1, exportedAt: new Date().toISOString(), site: await readSiteValues(db), server: await exportSavedServerSettings() };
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
  resetIndexingCache();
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
  const history = [entry, ...(await readHistory())].slice(0, HISTORY_MAX);
  const sql = await aiTables(getDatabase());
  await sql.run('DELETE FROM mayo_ai_settings WHERE name = ?', [HISTORY_NAME]);
  await sql.run('INSERT INTO mayo_ai_settings (name, value) VALUES (?, ?)', [HISTORY_NAME, JSON.stringify(history)]);
}

/** History without the snapshots (the admin list); revert uses the stored snapshot. */
export async function listSettingsHistory(): Promise<Array<Omit<SettingsHistoryEntry, 'before' | 'after'>>> {
  return (await readHistory()).map(({ before: _b, after: _a, ...rest }) => rest);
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
  const { skippedLocked } = exact
    ? await replaceSavedServerSettings(file.server)
    : await importSavedServerSettings(file.server);
  await writeSiteValues(db, file.site);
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
