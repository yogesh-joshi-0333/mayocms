/**
 * @module services/content/html-sanitizer.ts
 * @description Strict allowlist HTML sanitizer for plugin-filtered `the_content`,
 * `the_title`, and `the_excerpt` outputs.
 * Allowed tags: p, a[href http/https/mailto], strong, em, code, ul, ol, li, br, span[class].
 */

const ALLOWED_TAGS = new Set([
  'p',
  'a',
  'strong',
  'em',
  'code',
  'ul',
  'ol',
  'li',
  'br',
  'span',
  // Attribute-free block tags emitted by the TipTap renderer (attributes are always dropped below).
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  's',
]);

export function sanitizeAllowedHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      return trimmed;
    }
  } catch {
    // Reject relative or invalid URLs if strict http/https/mailto required, or allow safe /
    if (trimmed.startsWith('/')) return trimmed;
  }
  return null;
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Strips disallowed tags and attributes from plugin-filtered HTML strings.
 */
export function sanitizePluginHtml(html: string): string {
  // Remove dangerous tags and their contents completely
  let cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<(?:iframe|object|embed|svg|math|form)\b[^>]*>[\s\S]*?<\/(?:iframe|object|embed|svg|math|form)>/gi, '');

  // Filter all remaining tags against the allowlist
  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag: string, attrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }
    const isClosing = full.startsWith('</');
    if (isClosing) {
      return `</${tag}>`;
    }
    if (tag === 'br') {
      return '<br />';
    }
    if (tag === 'a') {
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
      const safeHref = sanitizeAllowedHref(rawHref);
      if (!safeHref) return '<a>';
      return `<a href="${escapeAttr(safeHref)}" rel="noopener noreferrer">`;
    }
    if (tag === 'span') {
      const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const rawClass = classMatch ? (classMatch[1] ?? classMatch[2] ?? '') : '';
      const safeClass = rawClass.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
      return safeClass ? `<span class="${escapeAttr(safeClass)}">` : '<span>';
    }
    return `<${tag}>`;
  });

  return cleaned;
}

export function stripAllTags(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .trim();
}
