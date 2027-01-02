/**
 * @module services/content/design-sanitizer.ts
 * @description Cleans the HTML and CSS of a visual design (the `design` block made in the admin's
 * visual editor) before it reaches the public site.
 *
 * HTML: an allowlist of layout and text tags with an allowlist of attributes. Scripts, styles,
 * frames, forms, SVG/MathML, comments and event handlers are removed; links and image sources must be
 * http(s), mailto or site paths; `style` attributes go through the CSS rules below. Text between tags
 * is re-escaped, so nothing the allowlist did not produce can become markup.
 *
 * CSS: comments, `@import`/`@charset`/`@namespace`, `expression()`, `behavior`, `-moz-binding`,
 * `javascript:`/`vbscript:`, backslash escapes and `</` are refused; `url()` must be http(s), a site path
 * or a data: image. Every selector is scoped to the design's own wrapper (`.mayo-design-<id>`), so a
 * design can never restyle the rest of the site (`body`, `html`, `:root` and `*` become the wrapper).
 */

const MAX_HTML = 500_000;
const MAX_CSS = 200_000;

/** Elements whose whole content is dropped. */
const DROP_WITH_CONTENT = /<(script|style|iframe|object|embed|svg|math|form|template|noscript|textarea|select|title|head|xmp|noembed|noframes|plaintext)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

const ALLOWED_TAGS = new Set([
  'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption',
  'p', 'span', 'a', 'strong', 'b', 'em', 'i', 'u', 's', 'small', 'mark', 'sub', 'sup', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'img', 'picture', 'source',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'details', 'summary',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'source']);

const GLOBAL_ATTRS = new Set(['class', 'id', 'title', 'role', 'lang', 'dir', 'style']);
const TAG_ATTRS: Record<string, ReadonlySet<string>> = {
  a: new Set(['href', 'target', 'rel']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading', 'srcset', 'sizes']),
  source: new Set(['srcset', 'sizes', 'media', 'type']),
  td: new Set(['colspan', 'rowspan']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  ol: new Set(['start', 'reversed']),
  details: new Set(['open']),
};

function escapeText(text: string): string {
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Decodes the entities browsers decode in attribute values, so `&#106;avascript:` cannot sneak past. */
const ATTR_ENTITIES: Record<string, string> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
};

/**
 * Decodes the entities browsers decode in attribute values, so `&#106;avascript:` cannot sneak past.
 * One pass, like a browser: `&amp;lt;` becomes `&lt;`, never `<`.
 */
export function decodeEntities(v: string): string {
  return v.replace(
    /&(?:#x([0-9a-f]+);?|#(\d+);?|(colon|tab|newline|amp|quot|apos|lt|gt);)/gi,
    (_, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (hex !== undefined) return String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff));
      if (dec !== undefined) return String.fromCodePoint(Math.min(parseInt(dec, 10), 0x10ffff));
      return ATTR_ENTITIES[(name ?? '').toLowerCase()] ?? '';
    },
  );
}

export function safeDesignUrl(raw: string, allowDataImage = false): string | null {
  // Browsers ignore control characters and whitespace inside URLs (java\tscript:), so strip them first.
  // eslint-disable-next-line no-control-regex
  const v = decodeEntities(raw).replace(/[\u0000- \u007f-\u009f]/g, '');
  if (!v) return null;
  if (/^(https?:|mailto:)/i.test(v)) return v;
  if (allowDataImage && /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null; // javascript:, data:, vbscript:, file:, …
  if (v.startsWith('//')) return null; // protocol-relative: other host
  return v; // site path (/x), relative path or #anchor
}

function safeSrcset(raw: string): string | null {
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const [url, descriptor] = part.split(/\s+/, 2);
    const safe = url ? safeDesignUrl(url) : null;
    if (!safe) return null;
    if (descriptor && !/^\d+(\.\d+)?[wx]$/.test(descriptor)) return null;
    out.push(descriptor ? `${safe} ${descriptor}` : safe);
  }
  return out.length ? out.join(', ') : null;
}

/** Sanitises CSS declarations (a style attribute, or the inside of one rule). Returns '' if unsafe. */
export function sanitizeCssDeclarations(css: string): string {
  const decls: string[] = [];
  for (const raw of css.split(';')) {
    const decl = raw.trim();
    if (!decl) continue;
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!/^-?[a-z][a-z0-9-]*$/.test(prop)) continue;
    if (prop === 'behavior' || prop === '-moz-binding') continue;
    if (!isSafeCssValue(value)) continue;
    decls.push(`${prop}: ${value}`);
  }
  return decls.join('; ');
}

function isSafeCssValue(value: string): boolean {
  if (/[\\<>]/.test(value)) return false; // escapes and markup
  if (/expression\s*\(|javascript:|vbscript:|@import/i.test(value)) return false;
  // Inside url( ) the pattern stops at the next parenthesis: ".*?" rescanned the rest of the value from every
  // "url(" (quadratic time). A url with parentheses in it is refused, like any other unreadable one.
  for (const m of value.matchAll(/url\(\s*(['"]?)([^()]*?)\1\s*\)/gi)) {
    if (!safeDesignUrl(m[2] ?? '', true)) return false;
  }
  // A url( that the pattern above could not read (unbalanced) is refused.
  const urlCount = (value.match(/url\(/gi) ?? []).length;
  const readable = [...value.matchAll(/url\(\s*(['"]?)([^()]*?)\1\s*\)/gi)].length;
  return urlCount === readable;
}

function sanitizeAttrs(tag: string, attrs: string): string {
  const allowed = TAG_ATTRS[tag];
  const out: string[] = [];
  let hasBlankTarget = false;
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of attrs.matchAll(re)) {
    const name = (m[1] ?? '').toLowerCase();
    const raw = m[2] ?? m[3] ?? m[4] ?? '';
    if (name.startsWith('on')) continue; // event handlers
    const isAria = /^aria-[a-z]+$/.test(name);
    const isData = /^data-[a-z0-9-]+$/.test(name) && name !== 'data-gjs-type';
    if (!GLOBAL_ATTRS.has(name) && !allowed?.has(name) && !isAria && !isData) continue;
    let value = raw;
    if (name === 'href') {
      const safe = safeDesignUrl(raw);
      if (!safe) continue;
      value = safe;
    } else if (name === 'src') {
      const safe = safeDesignUrl(raw, true);
      if (!safe) continue;
      value = safe;
    } else if (name === 'srcset') {
      const safe = safeSrcset(raw);
      if (!safe) continue;
      value = safe;
    } else if (name === 'style') {
      value = sanitizeCssDeclarations(decodeEntities(raw));
      if (!value) continue;
    } else if (name === 'target') {
      if (raw !== '_blank' && raw !== '_self') continue;
      if (raw === '_blank') hasBlankTarget = true;
    } else if (name === 'rel') {
      continue; // set below
    } else if (['width', 'height', 'colspan', 'rowspan', 'start'].includes(name)) {
      if (!/^\d{1,5}$/.test(raw)) continue;
    } else if (name === 'id' || name === 'class') {
      value = raw.replace(/[^\w\s-]/g, '');
    }
    out.push(`${name}="${escapeAttr(value)}"`);
  }
  if (tag === 'a' && hasBlankTarget) out.push('rel="noopener noreferrer"');
  return out.length ? ` ${out.join(' ')}` : '';
}

/** Sanitises the HTML of a visual design. */
export function sanitizeDesignHtml(html: string): string {
  if (typeof html !== 'string' || !html) return '';
  let s = html.slice(0, MAX_HTML);
  s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  s = s.replace(DROP_WITH_CONTENT, '');
  // Unclosed dangerous elements: drop from the tag to the end.
  s = s.replace(/<(script|style|iframe|object|embed|svg|math|form|template|noscript|textarea|xmp|plaintext)\b[\s\S]*$/i, '');

  let out = '';
  let last = 0;
  // Never crosses an unquoted "<": otherwise every "<" rescans the rest of the input (quadratic time).
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
  for (const m of s.matchAll(tagRe)) {
    out += escapeText(s.slice(last, m.index));
    last = (m.index ?? 0) + m[0].length;
    const tag = (m[1] ?? '').toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (m[0].startsWith('</')) {
      if (!VOID_TAGS.has(tag)) out += `</${tag}>`;
      continue;
    }
    out += `<${tag}${sanitizeAttrs(tag, m[2] ?? '')}${VOID_TAGS.has(tag) ? ' /' : ''}>`;
  }
  out += escapeText(s.slice(last));
  return out;
}

/** Makes a design id safe for a class name. */
export function designScopeClass(id: string): string {
  return `mayo-design-${String(id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'x'}`;
}

function scopeSelectorList(selectors: string, scope: string): string | null {
  const out: string[] = [];
  for (const raw of selectors.split(',')) {
    const sel = raw.trim();
    if (!sel) continue;
    if (/[<>{}\\]|expression|javascript:/i.test(sel.replace(/\s>\s|>/g, ' '))) return null;
    // body/html/:root/* at the start mean "the whole design" here, never the whole page.
    const rest = sel.replace(/^(?:html\s*)?(?:body|:root|html|\*)(?=$|[\s.#[:>+~])/i, '');
    out.push(rest === sel ? `.${scope} ${sel}` : `.${scope}${rest}`);
  }
  return out.length ? out.join(', ') : null;
}

/** Sanitises a design's stylesheet and scopes every rule to `.mayo-design-<id>`. */
export function sanitizeDesignCss(css: string, scopeId: string): string {
  if (typeof css !== 'string' || !css) return '';
  const scope = designScopeClass(scopeId);
  let s = css.slice(0, MAX_CSS).replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
  // Never let CSS close the <style> element: no `<` at all, and no backslash escapes (removing them
  // all at once, not pattern by pattern, so removals cannot join into a new `</style>`).
  s = s.replace(/[<\\]/g, '');
  return scopeBlock(s, scope).replace(/</g, '');
}

/** Deepest @media/@supports/@container nesting kept; deeper rules are dropped, not recursed into. */
const MAX_CSS_NESTING = 32;

function scopeBlock(css: string, scope: string, depth = 0): string {
  if (depth > MAX_CSS_NESTING) return '';
  const out: string[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open === -1) break;
    const head = css.slice(i, open).trim();
    // find the matching close brace
    let braceDepth = 1; // local brace counter; the recursion depth is the `depth` parameter
    let j = open + 1;
    while (j < css.length && braceDepth > 0) {
      if (css[j] === '{') braceDepth++;
      else if (css[j] === '}') braceDepth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    i = j;
    if (head.startsWith('@')) {
      const at = head.toLowerCase();
      if (at.startsWith('@media') || at.startsWith('@supports') || at.startsWith('@container')) {
        // Conditions only: letters, digits, spaces and ( ) : , . % / - (no markup, braces or `;`).
        if (!/^@[a-z-]+[a-z0-9\s():,.%/-]*$/i.test(head) || /expression|javascript/i.test(head)) continue;
        const inner = scopeBlock(body, scope, depth + 1);
        if (inner) out.push(`${head} {\n${inner}\n}`);
      } else if (at.startsWith('@keyframes') || at.startsWith('@-webkit-keyframes')) {
        if (!/^@(-webkit-)?keyframes\s+[a-zA-Z0-9_-]+$/.test(head)) continue;
        const frames: string[] = [];
        for (const fm of body.matchAll(/(?<![a-z0-9%,\s.])([a-z0-9%,\s.]+)\{([^{}]*)\}/gi)) {
          const decls = sanitizeCssDeclarations(fm[2] ?? '');
          if (decls) frames.push(`${(fm[1] ?? '').trim()} { ${decls} }`);
        }
        out.push(`${head} {\n${frames.join('\n')}\n}`);
      } else if (at === '@font-face') {
        const decls = sanitizeCssDeclarations(body);
        if (decls) out.push(`@font-face { ${decls} }`);
      }
      // @import, @charset, @namespace, @page, … are dropped
      continue;
    }
    if (/[{}]/.test(body)) continue; // a plain rule never contains braces
    const selectors = scopeSelectorList(head, scope);
    const decls = sanitizeCssDeclarations(body);
    if (selectors && decls) out.push(`${selectors} { ${decls} }`);
  }
  return out.join('\n');
}

export interface DesignBlockAttrs {
  id?: unknown;
  html?: unknown;
  css?: unknown;
}

/** Final public HTML for one design block: the scoped <style> plus the cleaned markup in its wrapper. */
export function renderDesignBlock(attrs: DesignBlockAttrs | undefined | null): string {
  const id = typeof attrs?.id === 'string' ? attrs.id : 'x';
  const scope = designScopeClass(id);
  const html = sanitizeDesignHtml(typeof attrs?.html === 'string' ? attrs.html : '');
  const css = sanitizeDesignCss(typeof attrs?.css === 'string' ? attrs.css : '', id);
  return `${css ? `<style>${css}</style>` : ''}<div class="mayo-design ${scope}">${html}</div>`;
}
