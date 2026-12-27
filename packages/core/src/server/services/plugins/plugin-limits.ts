/**
 * @module services/plugins/plugin-limits.ts
 * @description Hourly limits per plugin (PLUGIN-005): a plugin cannot fill the site with drafts or mail without end.
 */

/** Drafts a plugin may create per hour (ctx.posts.create). */
export const DRAFTS_PER_HOUR = 100;

/** Outbound requests a plugin may make per hour (ctx.http.fetch). */
export const FETCH_PER_HOUR = 600;

const windows = new Map<string, { start: number; count: number }>();

/** True and counts one use while the plugin is under `limit` in the current hour; false when it is used up. */
export function takeHourlyToken(kind: string, plugin: string, limit: number, now = Date.now()): boolean {
  const key = `${kind}\u0000${plugin}`;
  const w = windows.get(key);
  if (!w || now - w.start >= 3_600_000) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  if (w.count >= limit) return false;
  w.count += 1;
  return true;
}
