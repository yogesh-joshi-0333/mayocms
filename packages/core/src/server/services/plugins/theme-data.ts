/**
 * @module services/plugins/theme-data.ts
 * @description Read-only plugin data and template parts for themes (permission `site:data`).
 *
 * A plugin registers `ctx.site.data('products', handler)` or `ctx.site.part('product-grid', handler)`.
 * A theme asks for them by plugin slug and name (`getPluginData`, `getPluginPart` in the theme API),
 * so it never reaches into plugin tables or files. Data is copied as plain JSON (size capped); parts
 * are HTML sanitised with the plugin allowlist. When the plugin is not active, does not provide that
 * name, fails or times out, the theme gets `null` / `''` and can show its own fallback.
 */

import { pluginEngine } from './plugin-engine.js';
import { sanitizePluginHtml } from '../content/html-sanitizer.js';

/** Data and part names: lowercase letters, digits, "-" and "_", starting with a letter. */
export const THEME_DATA_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const PLUGIN_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Largest JSON a plugin may hand to a theme in one call. */
export const MAX_THEME_DATA_BYTES = 256 * 1024;
/** Largest query a theme may pass to a plugin. */
export const MAX_THEME_QUERY_BYTES = 4 * 1024;

/** Engine filter names; ':' keeps them apart from hook names a plugin could listen to. */
export const themeDataFilterName = (plugin: string, name: string) => `theme_data:${plugin}:${name}`;
export const themePartFilterName = (plugin: string, name: string) => `theme_part:${plugin}:${name}`;

const MISSING = Symbol('theme-data-missing');

/** A plain-JSON copy of value (no prototypes, functions or cycles), or undefined if not JSON or too big. */
export function plainJson(value: unknown, maxBytes: number): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (text === undefined || Buffer.byteLength(text, 'utf8') > maxBytes) return undefined;
  return JSON.parse(text) as unknown;
}

function validRef(plugin: unknown, name: unknown): boolean {
  return typeof plugin === 'string' && PLUGIN_SLUG.test(plugin) && typeof name === 'string' && THEME_DATA_NAME.test(name);
}

async function ask(filterName: string, query: unknown): Promise<unknown> {
  const safeQuery = plainJson(query ?? {}, MAX_THEME_QUERY_BYTES);
  const context = { query: safeQuery && typeof safeQuery === 'object' && !Array.isArray(safeQuery) ? safeQuery : {} };
  try {
    return await pluginEngine.filters.apply<unknown>(filterName, MISSING, context);
  } catch {
    return MISSING;
  }
}

/**
 * Read-only data a plugin shares with themes, as a plain JSON copy. Strings in it are plugin text:
 * print them escaped (Astro `{value}` does), never with `set:html`. Returns null when the plugin is
 * not active or does not provide `name`, so the theme can hide the section or show its own fallback.
 */
export async function getPluginData(plugin: string, name: string, query?: Record<string, unknown>): Promise<unknown> {
  if (!validRef(plugin, name)) return null;
  const out = await ask(themeDataFilterName(plugin, name), query);
  if (out === MISSING || out === undefined || out === null) return null;
  const copy = plainJson(out, MAX_THEME_DATA_BYTES);
  return copy === undefined ? null : copy;
}

/** A sanitised HTML part (e.g. a product grid) a plugin offers to themes; '' when not available. */
export async function getPluginPart(plugin: string, name: string, args?: Record<string, unknown>): Promise<string> {
  if (!validRef(plugin, name)) return '';
  const out = await ask(themePartFilterName(plugin, name), args);
  return typeof out === 'string' && out ? sanitizePluginHtml(out, { images: true }) : '';
}
