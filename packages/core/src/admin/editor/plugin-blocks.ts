/**
 * Plugin blocks in the post editor: a plugin's settings form (plugin.json "blocks") that inserts one
 * of its shortcodes as its own paragraph. Rendering is the shortcode's (sanitised on the server).
 */

export interface PluginBlockField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'boolean';
  options?: string[];
  default?: string;
  required?: boolean;
}

export interface PluginBlockItem {
  name: string;
  label: string;
  description?: string;
  shortcode: string;
  fields: PluginBlockField[];
  plugin: string;
  pluginName: string;
}

// Same shapes the server parser accepts (shortcodes.ts); anything else would insert
// text the server reads back as a different shortcode, or not at all.
const SHORTCODE_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const ATTR_KEY = /^[a-z0-9_-]{1,32}$/;
const MAX_ATTRS = 20;

/** `[name key="value" ...]`; empty values are left out; quotes, brackets and control characters are removed. A damaged name inserts nothing. */
export function buildShortcode(shortcode: string, fields: PluginBlockField[], values: Record<string, string>): string {
  if (typeof shortcode !== 'string' || !SHORTCODE_NAME.test(shortcode)) return '';
  const parts = [shortcode];
  const seen = new Set<string>();
  for (const f of Array.isArray(fields) ? fields : []) {
    if (parts.length - 1 >= MAX_ATTRS) break;
    if (!f || typeof f.key !== 'string' || !ATTR_KEY.test(f.key) || seen.has(f.key)) continue;
    seen.add(f.key);
    const rawValue = values && typeof values === 'object' ? values[f.key] : undefined;
    const cleaned = String(rawValue ?? '')
      .replace(/["\[\]\u0000-\u001F\u007F]/g, '')
      .trim();
    // Cut by code point so a value never ends in half a character.
    const raw = [...cleaned].slice(0, 500).join('');
    if (!raw || (f.type === 'boolean' && raw !== 'true')) continue;
    if (f.type === 'select' && Array.isArray(f.options) && f.options.length > 0 && !f.options.includes(raw)) continue;
    if (f.type === 'number' && !Number.isFinite(Number(raw))) continue;
    parts.push(f.type === 'boolean' ? f.key : `${f.key}="${raw}"`);
  }
  return `[${parts.join(' ')}]`;
}
