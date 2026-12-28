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

/**
 * True when a secret declared with `hosts` in plugin.json may be sent to `host`
 * (Audit 213). No list (or an empty one) keeps the old behaviour: any host the
 * plugin already has `http:fetch:<host>` permission for. A list is exact,
 * port included: `api.example.com` does not cover `api.example.com:8443`.
 */
export function secretHostsAllow(hosts: string[] | undefined, host: string): boolean {
  if (!hosts || hosts.length === 0) return true;
  return hosts.some((h) => h.toLowerCase() === host.toLowerCase());
}

/** A storage/option key: 1-128 printable characters, no spaces or control characters. */
export function isValidPluginDataKey(key: unknown): key is string {
  return typeof key === 'string' && key.length >= 1 && key.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(key);
}

/** Most keys one plugin may keep in ctx.storage. */
export const PLUGIN_STORAGE_MAX_KEYS = 1000;
/** Biggest single ctx.options value (options are settings, not a data store). */
export const PLUGIN_OPTION_MAX_BYTES = 256 * 1024;
/** Most private files one plugin may keep through ctx.files.put. */
export const PLUGIN_FILES_MAX_COUNT = 1000;

function megabytes(env: NodeJS.ProcessEnv, name: string, fallbackMb: number): number {
  const n = Number.parseInt(env[name] ?? '', 10);
  return (Number.isFinite(n) && n >= 1 ? n : fallbackMb) * 1024 * 1024;
}

/** Total ctx.storage bytes per plugin (`MAYO_PLUGIN_STORAGE_MAX_MB`, default 10 MB). */
export function pluginStorageMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  return megabytes(env, 'MAYO_PLUGIN_STORAGE_MAX_MB', 10);
}

/** Total private-file bytes per plugin (`MAYO_PLUGIN_FILES_MAX_MB`, default 100 MB). */
export function pluginFilesMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  return megabytes(env, 'MAYO_PLUGIN_FILES_MAX_MB', 100);
}

/** Message for a refused activation, or null when one more plugin may start. */
export function activePluginLimitMessage(running: number, max: number): string | null {
  if (running < max) return null;
  return `Cannot activate: ${running} plugins already run and the limit is ${max}. Deactivate one first, or raise MAYO_MAX_ACTIVE_PLUGINS if the host has enough memory.`;
}
