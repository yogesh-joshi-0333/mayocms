/**
 * @module services/plugins/shortcodes.ts
 * @description Plugin shortcodes (Plugin Platform v2, P1-7), like WordPress `[gallery id="3"]`.
 *
 * A plugin registers `ctx.shortcodes.add('pricing', handler)` (permission `shortcodes`). When a
 * post paragraph contains only a registered shortcode, Mayo asks the plugin for HTML and replaces
 * the paragraph with a `rawHtml` block, which every renderer sanitises with the plugin allowlist
 * (no scripts, no event handlers, safe URLs only). Unknown shortcodes stay as plain text.
 *
 * Names are unique across plugins: the first active plugin owns a name until it is deactivated.
 */

import { z } from 'zod';
import { pluginEngine } from './plugin-engine.js';
import { sanitizePluginHtml } from '../content/html-sanitizer.js';

export const SHORTCODE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
/** Shortcodes expanded per post (each is a call into a plugin process). */
export const MAX_SHORTCODES_PER_POST = 20;
const MAX_ATTRS = 20;
const MAX_ATTR_VALUE = 500;

// One registry per process: the Astro SSR bundle has its own copy of this module (like plugin-engine.ts).
const GLOBAL_KEY = '__mayo_shortcode_owners__';
const g = globalThis as unknown as Record<string, Map<string, string> | undefined>;
const owners: Map<string, string> = g[GLOBAL_KEY] ?? (g[GLOBAL_KEY] = new Map<string, string>());

/** Engine filter name; ':' keeps it apart from hook names a plugin could listen to. */
export const shortcodeFilterName = (name: string) => `shortcode:${name}`;

/** Claims a shortcode name for a plugin. Returns an error message if taken or invalid. */
export function claimShortcode(name: unknown, pluginSlug: string): string | null {
  if (typeof name !== 'string' || !SHORTCODE_NAME.test(name)) return `Invalid shortcode name "${String(name)}".`;
  const owner = owners.get(name);
  if (owner && owner !== pluginSlug) return `Shortcode [${name}] is already provided by the plugin "${owner}".`;
  owners.set(name, pluginSlug);
  return null;
}

export function releasePluginShortcodes(pluginSlug: string): void {
  for (const [name, owner] of owners) if (owner === pluginSlug) owners.delete(name);
}

export function registeredShortcodes(): Array<{ name: string; plugin: string }> {
  return [...owners].map(([name, plugin]) => ({ name, plugin })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Parses `[name a="1" b='2' c=3 flag]` (the whole string). Returns null if it is not one shortcode. */
export function parseShortcode(text: string): { name: string; attrs: Record<string, string> } | null {
  const m = /^\[([a-z][a-z0-9_-]{0,31})((?:\s+[a-z0-9_-]{1,32}(?:=(?:"[^"\]]*"|'[^'\]]*'|[^\s"'\]]+))?)*)\s*\/?\]$/.exec(text.trim());
  if (!m) return null;
  const attrs: Record<string, string> = {};
  const re = /([a-z0-9_-]{1,32})(?:=(?:"([^"\]]*)"|'([^'\]]*)'|([^\s"'\]]+)))?/g;
  let a: RegExpExecArray | null;
  let count = 0;
  while ((a = re.exec(m[2] ?? '')) && count < MAX_ATTRS) {
    // defineProperty, not assignment: an attribute literally named __proto__
    // (or constructor/prototype) must be plain data for the plugin, never a
    // prototype write on the object handed across.
    Object.defineProperty(attrs, a[1]!, {
      value: (a[2] ?? a[3] ?? a[4] ?? 'true').slice(0, MAX_ATTR_VALUE),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    count += 1;
  }
  return { name: m[1]!, attrs };
}

async function callShortcode(sc: { name: string; attrs: Record<string, string> }, post?: ShortcodePost | null): Promise<string> {
  const context = {
    name: sc.name,
    attrs: sc.attrs,
    post: post ? { id: post.id, slug: post.slug, title: post.title, type: post.type ?? post.postTypeSlug ?? 'post' } : null,
  };
  try {
    const result = await pluginEngine.filters.apply(shortcodeFilterName(sc.name), '', context);
    return typeof result === 'string' ? sanitizePluginHtml(result, { images: true }) : '';
  } catch {
    return '';
  }
}

/** Sanitised HTML for one shortcode text like `[pricing plan="pro"]`, or null if unknown/invalid. */
export async function renderShortcodeText(text: string, post?: ShortcodePost | null): Promise<string | null> {
  const sc = parseShortcode(text);
  if (!sc || !owners.has(sc.name)) return null;
  return callShortcode(sc, post);
}

type Block = { type?: string; content?: Array<{ type?: string; text?: string }>; attrs?: Record<string, unknown> };

/** The text of a paragraph made only of text nodes (marks are fine), else null. */
function paragraphText(block: Block): string | null {
  if (block?.type !== 'paragraph' || !Array.isArray(block.content) || block.content.length === 0) return null;
  if (!block.content.every((n) => n?.type === 'text' && typeof n.text === 'string')) return null;
  return block.content.map((n) => n.text).join('');
}

export interface ShortcodePost {
  id: string;
  slug: string;
  title: string;
  type?: string;
  postTypeSlug?: string;
}

/**
 * Replaces paragraphs that are exactly one registered shortcode with the plugin's sanitised HTML.
 * Returns the same array when nothing changed. Plugins only get the shortcode's attributes and
 * basic post fields, never the post body.
 */
export async function expandShortcodes<T>(blocks: T[], post?: ShortcodePost | null): Promise<T[]> {
  if (!Array.isArray(blocks) || owners.size === 0) return blocks;
  let calls = 0;
  let changed = false;
  const out: T[] = [];
  for (const block of blocks) {
    const text = paragraphText(block as Block);
    const sc = text === null ? null : parseShortcode(text);
    if (!sc || !owners.has(sc.name) || calls >= MAX_SHORTCODES_PER_POST) {
      out.push(block);
      continue;
    }
    calls += 1;
    const html = await callShortcode(sc, post);
    out.push({ type: 'rawHtml', attrs: { html, shortcode: sc.name } } as T);
    changed = true;
  }
  return changed ? out : blocks;
}

/**
 * Plugin blocks (plugin.json "blocks"): an editor-friendly form for one of the plugin's shortcodes.
 * The post editor shows the fields in Mayo's own dialog and inserts `[shortcode key="value" ...]`,
 * so blocks render exactly like the shortcode (sanitised) and no plugin code runs in the admin.
 */
const BlockFieldSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9_-]{1,32}$/),
    label: z.string().trim().min(1).max(80),
    type: z.enum(['text', 'number', 'select', 'boolean']).optional().default('text'),
    options: z.array(z.string().max(100).regex(/^[^"\]]*$/)).max(50).optional(),
    default: z.string().max(200).regex(/^[^"\]]*$/).optional(),
    required: z.boolean().optional(),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, 'Select fields need options.')
  .refine((f) => f.type === 'select' || !f.options?.length, 'Only select fields have options.')
  .refine((f) => new Set(f.options ?? []).size === (f.options ?? []).length, 'Field options must be unique.')
  .refine(
    (f) => f.type !== 'select' || f.default === undefined || (f.options ?? []).includes(f.default),
    'A select field default must be one of its options.'
  )
  .refine((f) => f.type !== 'number' || f.default === undefined || /^-?\d+(\.\d+)?$/.test(f.default), 'A number field default must be a number.')
  .refine((f) => f.type !== 'boolean' || f.default === undefined || ['true', 'false'].includes(f.default), 'A boolean field default must be "true" or "false".');

export const PluginBlocksSchema = z
  .array(
    z.object({
      name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
      label: z.string().trim().min(1).max(60),
      description: z.string().trim().max(200).optional(),
      shortcode: z.string().regex(SHORTCODE_NAME),
      fields: z
        .array(BlockFieldSchema)
        .max(20)
        .optional()
        .default([])
        .refine((f) => new Set(f.map((x) => x.key)).size === f.length, 'Block field keys must be unique.'),
    })
  )
  .max(20)
  .refine((b) => new Set(b.map((x) => x.name)).size === b.length, 'Block names must be unique.');
export type PluginBlock = z.infer<typeof PluginBlocksSchema>[number];

/** Blocks of active plugins whose shortcode that same plugin has registered (so they render). */
export function availablePluginBlocks(plugins: Array<{ slug: string; name: string; blocks?: PluginBlock[] }>): Array<PluginBlock & { plugin: string; pluginName: string }> {
  const out: Array<PluginBlock & { plugin: string; pluginName: string }> = [];
  for (const p of plugins) {
    for (const block of p.blocks ?? []) {
      if (owners.get(block.shortcode) === p.slug) out.push({ ...block, plugin: p.slug, pluginName: p.name });
    }
  }
  return out;
}
