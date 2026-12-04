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

/** `[name key="value" ...]`; empty values are left out; quotes, ] and line breaks are removed. */
export function buildShortcode(shortcode: string, fields: PluginBlockField[], values: Record<string, string>): string {
  const parts = [shortcode];
  for (const f of fields) {
    const raw = String(values[f.key] ?? '').replace(/["\]\r\n]/g, '').trim().slice(0, 500);
    if (!raw || (f.type === 'boolean' && raw !== 'true')) continue;
    parts.push(f.type === 'boolean' ? f.key : `${f.key}="${raw}"`);
  }
  return `[${parts.join(' ')}]`;
}
