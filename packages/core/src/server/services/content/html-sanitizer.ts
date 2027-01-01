/**
 * @module services/content/html-sanitizer.ts
 * @description Strict allowlist HTML sanitizer for plugin-filtered `the_content`,
 * `the_title`, and `the_excerpt` outputs.
 * Allowed tags: p, a[href http/https/mailto], strong, em, code, ul, ol, li, br, span[class],
 * table parts (th/td keep only scope, colspan, rowspan).
 * With `{ images: true }` (plugin shortcodes, theme parts and plugin pages): also figure[class], figcaption and
 * img from the site's own /uploads/ only (src, alt, width, height; always lazy).
 */

import { decodeEntities } from './design-sanitizer.js';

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
  'u',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  // Renderer-emitted structure (contents list, details): attributes rebuilt below, never copied.
  'details',
  'summary',
  'nav',
  // Footnote structure from the renderer (ids/hrefs narrowed below to fn-N / fnref-N only).
  'sup',
  'section',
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
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) return trimmed;
  }
  return null;
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** `/uploads/...` on this site: no other host, no `..`, no query, no characters that need escaping. */
const LOCAL_UPLOAD = /^\/uploads\/(?:[A-Za-z0-9_~%-][A-Za-z0-9._~%-]*\/)*[A-Za-z0-9_~%-][A-Za-z0-9._~%-]*$/;
const IMAGE_TAGS = new Set(['img', 'figure', 'figcaption']);

/** Value of one attribute (`name="v"`, `name='v'` or `name=v`), entities decoded; null when absent. */
function attrValue(attrs: string, name: string): string | null {
  const hit = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, 'i'));
  return hit ? decodeEntities(hit[1] ?? hit[2] ?? hit[3] ?? '') : null;
}

/** A local upload image rebuilt from scratch, or '' when its src is anything else. */
function safeImage(attrs: string): string {
  const src = attrValue(attrs, 'src') ?? '';
  if (!LOCAL_UPLOAD.test(src)) return '';
  // Browsers read `%2e%2e` as `..` and `%2f` as a separator: every segment must stay a plain name once decoded.
  for (const seg of src.split('/').slice(2)) {
    let plain: string;
    try {
      plain = decodeURIComponent(seg);
    } catch {
      return '';
    }
    if (/^\.+$/.test(plain) || /[\\/]/.test(plain)) return '';
  }
  let out = `<img src="${escapeAttr(src)}" alt="${escapeAttr((attrValue(attrs, 'alt') ?? '').slice(0, 500))}"`;
  for (const name of ['width', 'height']) {
    const n = Number(attrValue(attrs, name));
    if (Number.isInteger(n) && n >= 1 && n <= 10000) out += ` ${name}="${n}"`;
  }
  return `${out} loading="lazy" decoding="async" />`;
}

/**
 * Strips disallowed tags and attributes from plugin-filtered HTML strings.
 */
export function sanitizePluginHtml(html: string, options: { images?: boolean } = {}): string {
  // Comments first (an unfinished one runs to the end), then dangerous tags with their contents.
  let cleaned = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<script\b[^<>]*>[\s\S]*?(?:<\/script>|$)/gi, '')
    .replace(/<style\b[^<>]*>[\s\S]*?(?:<\/style>|$)/gi, '')
    .replace(/<(?:iframe|object|embed|svg|math|form)\b[^<>]*>[\s\S]*?(?:<\/(?:iframe|object|embed|svg|math|form)>|$)/gi, '');

  // Filter all remaining tags against the allowlist. Every other "<" is escaped in the same pass, so the
  // only tags in the result are ones written here: removing a tag cannot join its neighbours into another.
  // Tag patterns here never cross a "<" and unclosed pairs run to the end: otherwise every "<" rescans the
  // rest of the input, and 200 KB took a minute (one request blocks the whole server).
  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^<>]*)>|</g, (full, rawTag: string | undefined, attrs: string) => {
    if (rawTag === undefined) return '&lt;';
    const tag = rawTag.toLowerCase();
    const image = options.images === true && IMAGE_TAGS.has(tag);
    if (!ALLOWED_TAGS.has(tag) && !image) {
      return '';
    }
    const isClosing = full.startsWith('</');
    if (tag === 'img') return isClosing ? '' : safeImage(attrs);
    if (isClosing) {
      return `</${tag}>`;
    }
    if (tag === 'br') {
      return '<br />';
    }
    if (tag === 'a') {
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
      // Decode entities first (`?a=1&amp;b=2` is the URL `?a=1&b=2`): escapeAttr encodes once, so links
      // are not double-escaped, and encoded schemes (`&#106;avascript:`) are checked as what they are.
      const decoded = decodeEntities(rawHref);
      if (/^#fn(ref)?-\d{1,6}$/.test(decoded)) {
        const label = attrValue(attrs, 'aria-label');
        const safeLabel = label && /^Footnote \d{1,6}$|^Back to footnote \d{1,6} reference$/.test(label) ? ` aria-label="${escapeAttr(label)}"` : '';
        return `<a href="${escapeAttr(decoded)}"${safeLabel}>`;
      }
      const safeHref = sanitizeAllowedHref(decoded);
      if (!safeHref) return '<a>';
      return `<a href="${escapeAttr(safeHref)}" rel="noopener noreferrer">`;
    }
    if (tag === 'span' || tag === 'figure' || tag === 'nav' || tag === 'details') {
      const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const rawClass = classMatch ? (classMatch[1] ?? classMatch[2] ?? '') : '';
      const safeClass = rawClass.replace(/[^a-zA-Z0-9 _-]/g, '').trim();
      return safeClass ? `<${tag} class="${escapeAttr(safeClass)}">` : `<${tag}>`;
    }
    if (tag === 'th' || tag === 'td') {
      let kept = '';
      const scope = attrs.match(/\bscope\s*=\s*["']?(col|row)\b/i)?.[1];
      if (tag === 'th' && scope) kept += ` scope="${scope.toLowerCase()}"`;
      for (const name of ['colspan', 'rowspan']) {
        const n = Number(attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d{1,2})\\b`, 'i'))?.[1]);
        if (n > 1 && n <= 20) kept += ` ${name}="${n}"`;
      }
      return `<${tag}${kept}>`;
    }
    if (/^h[1-6]$/.test(tag)) {
      const id = attrValue(attrs, 'id') ?? '';
      return /^[a-z0-9][a-z0-9-]{0,119}$/.test(id) ? `<${tag} id="${escapeAttr(id)}">` : `<${tag}>`;
    }
    if (tag === 'code') {
      const cls = attrValue(attrs, 'class') ?? '';
      return /^language-[a-z0-9+#-]{1,20}$/.test(cls) ? `<code class="${escapeAttr(cls)}">` : '<code>';
    }
    if (tag === 'sup' || tag === 'li') {
      const id = attrValue(attrs, 'id') ?? '';
      const wanted = tag === 'sup' ? /^fnref-\d{1,6}$/ : /^fn-\d{1,6}$/;
      return wanted.test(id) ? `<${tag} id="${escapeAttr(id)}">` : `<${tag}>`;
    }
    if (tag === 'section') {
      const cls = attrValue(attrs, 'class') ?? '';
      return cls === 'mayo-footnotes' ? '<section class="mayo-footnotes" aria-label="Footnotes">' : '<section>';
    }
    if (tag === 'code') {
      const cls = attrValue(attrs, 'class') ?? '';
      return /^language-[a-z]{1,20}$/.test(cls) ? `<code class="${escapeAttr(cls)}">` : '<code>';
    }
    return `<${tag}>`;
  });

  return cleaned;
}

/**
 * Plugin output for the page <head>: only `<meta name|property="…" content="…">` survives
 * (no http-equiv, scripts, styles or links), rebuilt with escaped attributes.
 */
export function sanitizeHeadHtml(html: string): string {
  const out: string[] = [];
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = m[1] ?? '';
    const attr = (name: string): string | null => {
      const hit = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
      return hit ? (hit[1] ?? hit[2] ?? '') : null;
    };
    const content = attr('content');
    const name = attr('name');
    const property = name === null ? attr('property') : null;
    const key = name ?? property;
    if (content === null || key === null || !/^[a-zA-Z0-9:._-]{1,100}$/.test(key)) continue;
    out.push(`<meta ${name !== null ? 'name' : 'property'}="${key}" content="${escapeAttr(content)}" />`);
  }
  return out.join('\n');
}

export function stripAllTags(raw: string): string {
  return raw
    .replace(/<script\b[^<>]*>[\s\S]*?(?:<\/script>|$)/gi, '')
    .replace(/<[^<>]*>/g, '')
    // A tag left unfinished, or rebuilt by the removal above, loses its "<" ("1 < 2" keeps it).
    .replace(/<+(?=[a-zA-Z/!?])/g, '')
    .trim();
}
