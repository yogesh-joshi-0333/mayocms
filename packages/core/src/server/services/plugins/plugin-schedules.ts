/**
 * @module services/plugins/plugin-schedules.ts
 * @description Plugin schedules (Plugin Platform v2, P1-9), like WordPress cron:
 * `ctx.schedules.every('cleanup', '1h', handler)` (permission `schedules`).
 *
 * Runs in the Mayo process while the plugin is active, on a fixed set of intervals (5 minutes and
 * up). The last run time is stored (site_settings `plugin_schedule:<slug>/<name>`), so a restart
 * keeps the cadence instead of running everything at boot. A run never overlaps the previous one;
 * each call has the usual plugin time limit and failure counting.
 */

import { eq } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet, execRun } from '../../db/async-adapter.js';
import { pluginEngine } from './plugin-engine.js';

export const SCHEDULE_INTERVALS: Record<string, number> = {
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
  '1w': 7 * 24 * 60 * 60_000,
};
export const SCHEDULE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_PER_PLUGIN = 10;

interface Running {
  plugin: string;
  name: string;
  everyMs: number;
  timer: ReturnType<typeof setTimeout> | null;
  busy: boolean;
}

const GLOBAL_KEY = '__mayo_plugin_schedules__';
const g = globalThis as unknown as Record<string, Map<string, Running> | undefined>;
const schedules: Map<string, Running> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, Running>());

export const scheduleFilterName = (plugin: string, name: string) => `plugin_schedule:${plugin}/${name}`;
const settingKey = (plugin: string, name: string) => `plugin_schedule:${plugin}/${name}`;

/** Validates a schedule declared at activation; returns an error message or null. */
export function checkSchedule(plugin: string, name: unknown, every: unknown): string | null {
  if (typeof name !== 'string' || !SCHEDULE_NAME.test(name)) return `Invalid schedule name "${String(name)}".`;
  if (typeof every !== 'string' || !(every in SCHEDULE_INTERVALS)) {
    return `Schedule "${name}": "every" must be one of ${Object.keys(SCHEDULE_INTERVALS).join(', ')}.`;
  }
  const count = [...schedules.values()].filter((s) => s.plugin === plugin && s.name !== name).length;
  if (count >= MAX_PER_PLUGIN) return `At most ${MAX_PER_PLUGIN} schedules per plugin.`;
  return null;
}

async function lastRun(plugin: string, name: string): Promise<number> {
  try {
    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, settingKey(plugin, name))));
    const t = Date.parse(row?.value ?? '');
    return Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}

async function saveRun(plugin: string, name: string, at: Date): Promise<void> {
  const { db } = getDatabase();
  const { siteSettings } = schemaFor(db);
  const key = settingKey(plugin, name);
  const value = at.toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt: value }).onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: value } })
  );
}

/** Runs one schedule now (also used by tests). Skips if the previous run is still going. */
export async function runSchedule(plugin: string, name: string): Promise<boolean> {
  const s = schedules.get(`${plugin}/${name}`);
  if (!s || s.busy) return false;
  s.busy = true;
  const at = new Date();
  try {
    await saveRun(plugin, name, at).catch(() => undefined);
    await pluginEngine.filters.apply(scheduleFilterName(plugin, name), null, { name, scheduledAt: at.toISOString() });
    return true;
  } catch {
    return false;
  } finally {
    s.busy = false;
  }
}

function arm(s: Running, delayMs: number): void {
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    void runSchedule(s.plugin, s.name).finally(() => {
      if (schedules.get(`${s.plugin}/${s.name}`) === s) arm(s, s.everyMs);
    });
  }, Math.max(1_000, delayMs));
  // Never keeps the process (or a test run) alive on its own.
  s.timer.unref?.();
}

/** Starts (or restarts) a schedule; the first run waits for the rest of the interval since the last run. */
export async function startSchedule(plugin: string, name: string, every: string): Promise<void> {
  const everyMs = SCHEDULE_INTERVALS[every]!;
  const key = `${plugin}/${name}`;
  const existing = schedules.get(key);
  if (existing?.timer) clearTimeout(existing.timer);
  const s: Running = { plugin, name, everyMs, timer: null, busy: false };
  schedules.set(key, s);
  const since = Date.now() - (await lastRun(plugin, name));
  arm(s, since >= everyMs ? 5_000 : everyMs - since);
}

export function stopPluginSchedules(plugin: string): void {
  for (const [key, s] of schedules) {
    if (s.plugin !== plugin) continue;
    if (s.timer) clearTimeout(s.timer);
    schedules.delete(key);
  }
}

export function listSchedules(): Array<{ plugin: string; name: string; everyMs: number }> {
  return [...schedules.values()].map(({ plugin, name, everyMs }) => ({ plugin, name, everyMs }));
}
