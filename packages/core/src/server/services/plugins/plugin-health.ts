/**
 * @module services/plugins/plugin-health.ts
 * @description Failure record of each plugin that survives a restart. One row per plugin in
 * `plugin_health` (task 134): failure count, time of the last failure and the newest crashes.
 * Older builds kept one JSON value in `site_settings` (`plugin_health`); the first read imports
 * it into the table and removes the settings row, so no history is lost on upgrade.
 */

import { eq } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export const MAX_CRASH_HISTORY = 20;
const MAX_MESSAGE = 200;
const LEGACY_SETTING_KEY = 'plugin_health';

export interface PluginHealth {
  failures: number;
  lastFailureAt: string | null;
  crashes: Array<{ at: string; message: string }>;
}
export type HealthMap = Record<string, PluginHealth>;

/** Reads stored legacy text; anything that is not a valid record is dropped. */
export function parseHealth(raw: string | null | undefined): HealthMap {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: HealthMap = {};
  for (const [slug, v] of Object.entries(data as Record<string, unknown>)) {
    const h = v as Partial<PluginHealth> | null;
    if (!h || typeof h.failures !== 'number' || !Array.isArray(h.crashes)) continue;
    out[slug] = {
      failures: h.failures,
      lastFailureAt: typeof h.lastFailureAt === 'string' ? h.lastFailureAt : null,
      crashes: h.crashes.filter((c) => c && typeof c.at === 'string' && typeof c.message === 'string'),
    };
  }
  return out;
}

/** Returns a new map with one more failure for `slug`. */
export function addHealthFailure(map: HealthMap, slug: string, at: string, message: string): HealthMap {
  const prev = map[slug] ?? { failures: 0, lastFailureAt: null, crashes: [] };
  return {
    ...map,
    [slug]: {
      failures: prev.failures + 1,
      lastFailureAt: at,
      crashes: [...prev.crashes, { at, message: message.slice(0, MAX_MESSAGE) }].slice(-MAX_CRASH_HISTORY),
    },
  };
}

function parseCrashes(raw: string | null | undefined): PluginHealth['crashes'] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data
      .filter((c): c is { at: string; message: string } => !!c && typeof (c as { at?: unknown }).at === 'string' && typeof (c as { message?: unknown }).message === 'string')
      .slice(-MAX_CRASH_HISTORY);
  } catch {
    return [];
  }
}

async function upsertHealth(db: MayoDB, slug: string, health: PluginHealth, now: string): Promise<void> {
  const { pluginHealth } = schemaFor(db);
  const values = {
    slug,
    failures: health.failures,
    lastFailureAt: health.lastFailureAt,
    crashes: JSON.stringify(health.crashes.slice(-MAX_CRASH_HISTORY)),
    updatedAt: now,
  };
  await execRun(
    db
      .insert(pluginHealth)
      .values(values)
      .onConflictDoUpdate({
        target: pluginHealth.slug,
        set: { failures: values.failures, lastFailureAt: values.lastFailureAt, crashes: values.crashes, updatedAt: now },
      })
  );
}

/**
 * Imports the legacy settings record once: rows already in the table win (they are newer),
 * then the settings row is removed so the import never runs again.
 */
async function importLegacyHealth(db: MayoDB): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, LEGACY_SETTING_KEY)));
  if (!row) return;
  const legacy = parseHealth(row.value);
  const now = new Date().toISOString();
  for (const [slug, health] of Object.entries(legacy)) {
    const { pluginHealth } = schemaFor(db);
    const existing = await execGet(db.select({ slug: pluginHealth.slug }).from(pluginHealth).where(eq(pluginHealth.slug, slug)));
    if (!existing) await upsertHealth(db, slug, health, now);
  }
  await execRun(db.delete(siteSettings).where(eq(siteSettings.key, LEGACY_SETTING_KEY)));
}

export async function readPluginHealth(db: MayoDB): Promise<HealthMap> {
  await importLegacyHealth(db);
  const { pluginHealth } = schemaFor(db);
  const rows = await execAll(db.select().from(pluginHealth));
  const out: HealthMap = {};
  for (const row of rows) {
    out[row.slug] = { failures: row.failures, lastFailureAt: row.lastFailureAt ?? null, crashes: parseCrashes(row.crashes) };
  }
  return out;
}

export async function recordPluginHealthFailure(db: MayoDB, slug: string, message: string): Promise<void> {
  const now = new Date().toISOString();
  const current = (await readPluginHealth(db))[slug] ?? { failures: 0, lastFailureAt: null, crashes: [] };
  const next = addHealthFailure({ [slug]: current }, slug, now, message)[slug]!;
  await upsertHealth(db, slug, next, now);
}

/** Forgets one plugin's failure record (diagnostics reset, delete-with-data). */
export async function clearPluginHealth(db: MayoDB, slug: string): Promise<void> {
  await importLegacyHealth(db);
  const { pluginHealth } = schemaFor(db);
  await execRun(db.delete(pluginHealth).where(eq(pluginHealth.slug, slug)));
}
