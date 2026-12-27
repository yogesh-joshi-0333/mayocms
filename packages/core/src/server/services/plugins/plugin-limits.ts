/**
 * @module services/plugins/plugin-limits.ts
 * @description Hourly limits per plugin (PLUGIN-005): a plugin cannot fill the site with drafts or mail without end.
 */

/** Drafts a plugin may create per hour (ctx.posts.create). */
export const DRAFTS_PER_HOUR = 100;

/** Outbound requests a plugin may make per hour (ctx.http.fetch). */
export const FETCH_PER_HOUR = 600;

/** Host API calls (all methods together) a plugin may make per minute; stops a runaway loop from starving the site. */
export const RPC_PER_MINUTE = 3000;

const windows = new Map<string, { start: number; count: number }>();

/** True and counts one use while the plugin is under `limit` in the current hour; false when it is used up. */
export function takeHourlyToken(kind: string, plugin: string, limit: number, now = Date.now()): boolean {
  return takeWindowToken(kind, plugin, limit, 3_600_000, now);
}

/** Like `takeHourlyToken` with a window of `windowMs` milliseconds. */
export function takeWindowToken(kind: string, plugin: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const key = `${kind}\u0000${plugin}`;
  const w = windows.get(key);
  if (!w || now - w.start >= windowMs) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  if (w.count >= limit) return false;
  w.count += 1;
  return true;
}

/** Default number of plugins that may run at the same time (small hosts have about 1 GB of RAM). */
export const DEFAULT_MAX_ACTIVE_PLUGINS = 20;

/** The limit from `MAYO_MAX_ACTIVE_PLUGINS`; a missing or invalid value gives the default. */
export function maxActivePlugins(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.MAYO_MAX_ACTIVE_PLUGINS ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_MAX_ACTIVE_PLUGINS;
}

/** Message for a refused activation, or null when one more plugin may start. */
export function activePluginLimitMessage(running: number, max: number): string | null {
  if (running < max) return null;
  return `Cannot activate: ${running} plugins already run and the limit is ${max}. Deactivate one first, or raise MAYO_MAX_ACTIVE_PLUGINS if the host has enough memory.`;
}
