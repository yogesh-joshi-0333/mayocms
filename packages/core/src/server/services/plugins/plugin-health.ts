/**
 * @module services/plugins/plugin-health.ts
 * @description Failure record of each plugin that survives a restart. Kept as one JSON value in
 * `site_settings` (`plugin_health`): failure count, time of the last failure and the newest crashes.
 */

import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { siteSettings } from '../../db/schema.js';

export const MAX_CRASH_HISTORY = 20;
const MAX_MESSAGE = 200;
const SETTING_KEY = 'plugin_health';

export interface PluginHealth {
  failures: number;
  lastFailureAt: string | null;
  crashes: Array<{ at: string; message: string }>;
}
export type HealthMap = Record<string, PluginHealth>;

/** Reads the stored text; anything that is not a valid record is dropped. */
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

export async function readPluginHealth(db: MayoDB): Promise<HealthMap> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, SETTING_KEY)));
  return parseHealth(row?.value);
}

export async function recordPluginHealthFailure(db: MayoDB, slug: string, message: string): Promise<void> {
  const now = new Date().toISOString();
  const value = JSON.stringify(addHealthFailure(await readPluginHealth(db), slug, now, message));
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: SETTING_KEY, value, isPublic: false, updatedAt: now })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: now } })
  );
}
