import { renderDesignBlock, type DesignBlockAttrs } from './design-sanitizer.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { renderPluginForm } from '../plugins/plugin-forms.js';
import { mediaSrcset } from '../../../shared/media-srcset.js';
import { renderEmbedHtml } from './embeds.js';
import { slugifyText } from '../slugify.js';
import { migrateBlockAttrs } from '../../../shared/block-registry.js';

export interface TipTapNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

/**
 * Deepest block nesting the renderers follow. Stored blocks passed the validator's
 * 32-level cap, but legacy or imported rows may be far deeper; past this depth the
 * rest is dropped instead of overflowing the stack.
 */
const MAX_RENDER_DEPTH = 100;

export function extractPlainText(node: TipTapNode): string {
  // Iterative: a stored document nested tens of thousands of levels must not overflow.
  const parts: string[] = [];
  const stack: TipTapNode[] = node ? [node] : [];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (typeof current.text === 'string') {
      parts.push(current.text);
    } else if (Array.isArray(current.content)) {
      for (let i = current.content.length - 1; i >= 0; i--) stack.push(current.content[i]!);
    }
  }
  return parts.join('');
}

export interface HeadingAnchor {
  level: number;
  text: string;
  id: string;
  block: TipTapNode;
}

/**
 * Anchor ids for a document's top-level headings, in order. The same list drives the
 * heading `id` attributes and a contents (`toc`) block, so the links always match.
 * Gujarati/Hindi headings get the same Latin slug a post address would.
 */
export function headingAnchors(blocks: TipTapNode[]): HeadingAnchor[] {
  const used = new Map<string, number>();
  const anchors: HeadingAnchor[] = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type !== 'heading') continue;
    const text = extractPlainText(block).trim();
    if (!text) continue;
    const base = slugifyText(text) || 'section';
    const seen = (used.get(base) ?? 0) + 1;
    used.set(base, seen);
    const level = Math.min(Math.max(Number(block.attrs?.level ?? 2) || 2, 1), 6);
    anchors.push({ level, text, id: seen === 1 ? base : `${base}-${seen}`, block });
  }
  return anchors;
}

/** A contents list linking to the document's headings (empty when there are none in range). */
export function renderTocHtml(anchors: HeadingAnchor[], attrs: Record<string, unknown> | undefined): string {
  const maxLevel = attrs?.maxLevel === 2 || attrs?.maxLevel === 4 ? attrs.maxLevel : 3;
  const items = anchors.filter((a) => a.level <= maxLevel);
  if (items.length === 0) return '';
  const title = typeof attrs?.title === 'string' && attrs.title.trim() ? attrs.title.trim().slice(0, 100) : 'Contents';
  const list = items
    .map((a) => `<li class="mayo-toc-level-${a.level}"><a href="#${escapeHtml(a.id)}">${escapeHtml(a.text)}</a></li>`)
    .join('');
  return `<nav class="mayo-toc" aria-label="${escapeHtml(title)}"><p class="mayo-toc-title">${escapeHtml(title)}</p><ul>${list}</ul></nav>`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


/** Footnotes collected while one document renders, in the order their markers appear. */
export interface FootnoteContext { notes: string[] }

export function footnoteSectionHtml(ctx: FootnoteContext): string {
  if (ctx.notes.length === 0) return '';
  const items = ctx.notes.map((note, i) =>
    `<li id="fn-${i + 1}">${escapeHtml(note)} <a href="#fnref-${i + 1}" aria-label="Back to footnote ${i + 1} reference">\u21a9\ufe0e</a></li>`).join('');
  return `<section class="mayo-footnotes" aria-label="Footnotes"><ol>${items}</ol></section>`;
}

/** Code languages the editor may name; anything else renders as plain code. */
export const CODE_LANGUAGES = new Set([
  'javascript', 'js', 'typescript', 'ts', 'py', 'sh', 'yml', 'md', 'python', 'php', 'html', 'css', 'json', 'bash', 'sql', 'go', 'rust', 'java', 'c', 'cpp', 'csharp', 'ruby', 'yaml', 'markdown',
]);

const CODE_KEYWORDS = new Set(('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch throw typeof instanceof in of null undefined true false this void delete yield static get set interface type enum implements public private protected readonly abstract def print lambda pass with as raise elif not and or None True False echo fn func package go defer chan map struct impl trait match mut pub use int float double char bool long short unsigned signed namespace using vararg when object val fun').split(' '));

/**
 * Small original syntax highlighter (no dependency): keywords, strings, comments
 * and numbers get tok-* spans; every character is escaped first, so code can
 * never inject markup. Unknown languages stay plain.
 */
export function highlightCode(code: string, language: unknown): string {
  if (typeof language !== 'string' || !CODE_LANGUAGES.has(language)) return escapeHtml(code);
  const hashComments = ['python', 'bash', 'ruby', 'yaml'].includes(language);
  const token = new RegExp(
    String.raw`(\/\*[\s\S]*?\*\/|\/\/[^\n]*` + (hashComments ? String.raw`|#[^\n]*` : '') + ')' +
    String.raw`|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|` + '`(?:[^`\\\\]|\\\\.)*`' + ')' +
    String.raw`|\b(\d[\d_]*(?:\.\d+)?)\b` +
    String.raw`|\b([A-Za-z_$][\w$]*)\b`,
    'g',
  );
  let out = '';
  let last = 0;
  for (const m of code.matchAll(token)) {
    out += escapeHtml(code.slice(last, m.index));
    const [whole, comment, str, num, word] = m;
    if (comment) out += `<span class="tok-comment">${escapeHtml(comment)}</span>`;
    else if (str) out += `<span class="tok-string">${escapeHtml(str)}</span>`;
    else if (num) out += `<span class="tok-number">${escapeHtml(num)}</span>`;
    else if (word && CODE_KEYWORDS.has(word)) out += `<span class="tok-keyword">${escapeHtml(word)}</span>`;
    else out += escapeHtml(whole);
    last = m.index + whole.length;
  }
  return out + escapeHtml(code.slice(last));
}

export function sanitizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '#';
  // `//host` and `/\host` point to another site; only a single `/` is inside.
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '#';
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol)) {
      return trimmed;
    }
  } catch {
    // Reject unsafe protocols like javascript: or data:
  }
  return '#';
}

export function renderListItemHtml(item: TipTapNode, ctx?: FootnoteContext): string {
  return renderListItemAt(item, 0, ctx);
}

function renderListItemAt(item: TipTapNode, depth: number, ctx?: FootnoteContext): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  if (!Array.isArray(item.content)) return escapeHtml(extractPlainText(item));
  return item.content
    .map((child, i, all) => {
      if (child.type === 'paragraph') return paragraphGap(all[i - 1]) + renderInlineAt(child.content, depth + 1, ctx);
      if (child.type === 'bulletList') {
        return `<ul class="ap-ul">${(child.content ?? []).map((li) => `<li>${renderListItemAt(li, depth + 1, ctx)}</li>`).join('')}</ul>`;
      }
      if (child.type === 'orderedList') {
        return `<ol class="ap-ol"${listStartAttr(child)}>${(child.content ?? []).map((li) => `<li>${renderListItemAt(li, depth + 1, ctx)}</li>`).join('')}</ol>`;
      }
      return renderInlineAt([child], depth + 1, ctx);
    })
    .join('');
}

export function renderInlineHtml(nodes?: TipTapNode[], shared?: FootnoteContext): string {
  if (shared) return renderInlineAt(nodes, 0, shared);
  const ctx: FootnoteContext = { notes: [] };
  const html = renderInlineAt(nodes, 0, ctx);
  return ctx.notes.length ? `${html}${footnoteSectionHtml(ctx)}` : html;
}

/** Between two paragraphs drawn inside one element (a quote, a list item, a callout): an empty line, or their words run together. */
const paragraphGap = (previous: TipTapNode | undefined): string => (previous?.type === 'paragraph' ? '<br /><br />' : '');

function renderInlineAt(nodes: TipTapNode[] | undefined, depth: number, ctx?: FootnoteContext): string {
  if (!Array.isArray(nodes) || depth > MAX_RENDER_DEPTH) return '';
  return nodes
    .map((node, i) => {
      if (node.type === 'hardBreak') return '<br />';
      if (node.type === 'footnote') {
        const note = typeof node.attrs?.note === 'string' ? node.attrs.note.trim().slice(0, 2000) : '';
        if (!note || !ctx) return '';
        ctx.notes.push(note);
        const n = ctx.notes.length;
        return `<sup id="fnref-${n}"><a href="#fn-${n}" aria-label="Footnote ${n}">${n}</a></sup>`;
      }
      if (typeof node.text === 'string') {
        let html = escapeHtml(node.text);
        if (Array.isArray(node.marks)) {
          for (const mark of node.marks) {
            if (mark.type === 'bold') html = `<strong>${html}</strong>`;
            else if (mark.type === 'italic') html = `<em>${html}</em>`;
            else if (mark.type === 'strike') html = `<s>${html}</s>`;
            else if (mark.type === 'underline') html = `<u>${html}</u>`;
            else if (mark.type === 'code') html = `<code>${html}</code>`;
            else if (mark.type === 'link') {
              const safeHref = escapeHtml(sanitizeHref(String(mark.attrs?.href ?? '#')));
              html = `<a href="${safeHref}" rel="noopener noreferrer">${html}</a>`;
            }
          }
        }
        return html;
      }
      if (Array.isArray(node.content)) {
        if (node.type === 'paragraph') return paragraphGap(nodes[i - 1]) + renderInlineAt(node.content, depth + 1, ctx);
        if (node.type === 'bulletList') {
          return `<ul class="ap-ul">${node.content.map((li) => `<li>${renderListItemAt(li, depth + 1, ctx)}</li>`).join('')}</ul>`;
        }
        if (node.type === 'orderedList') {
          return `<ol class="ap-ol"${listStartAttr(node)}>${node.content.map((li) => `<li>${renderListItemAt(li, depth + 1, ctx)}</li>`).join('')}</ol>`;
        }
        return renderInlineAt(node.content, depth + 1, ctx);
      }
      return '';
    })
    .join('');
}

/** ` start="4"` for a numbered list that does not begin at 1, else nothing. */
export function listStartAttr(list: TipTapNode): string {
  const start = Number(list.attrs?.start ?? 1);
  return Number.isSafeInteger(start) && start !== 1 ? ` start="${start}"` : '';
}

function spanAttr(name: string, value: unknown): string {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n <= 20 ? ` ${name}="${n}"` : '';
}

function renderCellContent(cell: TipTapNode, depth: number, ctx?: FootnoteContext): string {
  const content = Array.isArray(cell.content) ? cell.content : [];
  // A single paragraph (what the editor writes) renders inline, without a <p> wrapper.
  if (content.length === 1 && content[0]?.type === 'paragraph') return renderInlineAt(content[0].content, depth + 1, ctx);
  return blocksToHtmlAt(content, depth + 1, {}, ctx);
}

/**
 * Renders a TipTap `table` node as a semantic table. A first row made only of header cells
 * becomes `<thead>` with `scope="col"`; header cells in other rows get `scope="row"`.
 */
export function renderTableHtml(table: TipTapNode, ctx?: FootnoteContext): string {
  return renderTableAt(table, 0, ctx);
}

function renderTableAt(table: TipTapNode, depth: number, ctx?: FootnoteContext): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  const rows = (Array.isArray(table.content) ? table.content : []).filter((r) => r.type === 'tableRow');
  const cellsOf = (row: TipTapNode) =>
    (Array.isArray(row.content) ? row.content : []).filter((c) => c.type === 'tableCell' || c.type === 'tableHeader');
  const first = rows[0];
  const hasHead = first !== undefined && cellsOf(first).length > 0 && cellsOf(first).every((c) => c.type === 'tableHeader');
  const renderRow = (row: TipTapNode, inHead: boolean) =>
    '<tr>' +
    cellsOf(row)
      .map((cell) => {
        const tag = cell.type === 'tableHeader' ? 'th' : 'td';
        const scope = tag === 'th' ? ` scope="${inHead ? 'col' : 'row'}"` : '';
        const spans = spanAttr('colspan', cell.attrs?.colspan) + spanAttr('rowspan', cell.attrs?.rowspan);
        return `<${tag}${scope}${spans}>${renderCellContent(cell, depth + 1, ctx)}</${tag}>`;
      })
      .join('') +
    '</tr>';
  const head = hasHead ? `<thead>${renderRow(first, true)}</thead>` : '';
  const body = (hasHead ? rows.slice(1) : rows).map((r) => renderRow(r, false)).join('');
  return `<table>${head}<tbody>${body}</tbody></table>`;
}

/** Plain-text summary of a table's header row, for an accessible name. */
export function tableHeaderSummary(table: TipTapNode): string {
  const first = Array.isArray(table.content) ? table.content[0] : undefined;
  const cells = Array.isArray(first?.content) ? first.content : [];
  if (cells.length === 0 || !cells.every((c) => c.type === 'tableHeader')) return '';
  return cells.map((c) => extractPlainText(c).trim()).filter(Boolean).join(', ').slice(0, 120);
}

/** A URL that is safe in `src`/`href`, or null (empty, `#` or an unsafe scheme such as javascript: or data:). */
function safeUrl(raw: unknown): string | null {
  const url = sanitizeHref(typeof raw === 'string' ? raw : '');
  return url === '#' ? null : url;
}

function renderImageHtml(attrs: Record<string, unknown> | undefined): string {
  const src = safeUrl(attrs?.src);
  if (!src) return '';
  // A decorative image is skipped by screen readers: empty alt, no caption, whatever alt was stored.
  const alt = attrs?.decorative === true ? '' : typeof attrs?.alt === 'string' ? attrs.alt : '';
  const responsive = mediaSrcset(src);
  const srcset = responsive ? ` srcset="${escapeHtml(responsive.srcset)}" sizes="${escapeHtml(responsive.sizes)}"` : '';
  const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : '';
  return `<figure class="mayo-figure"><img src="${escapeHtml(src)}"${srcset} alt="${escapeHtml(alt)}" loading="lazy" />${caption}</figure>`;
}

function renderGalleryHtml(attrs: Record<string, unknown> | undefined): string {
  const images = Array.isArray(attrs?.images)
    ? (attrs.images as Array<{ url?: unknown; alt?: unknown; decorative?: unknown }>)
    : [];
  const items = images
    .map((img) => {
      const src = safeUrl(img?.url);
      if (!src) return '';
      const alt = img.decorative === true ? '' : typeof img.alt === 'string' ? img.alt : '';
      return `<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" /></figure>`;
    })
    .join('');
  return items ? `<div class="mayo-gallery">${items}</div>` : '';
}

/** Plain text with its line breaks. */
function textLines(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br />');
}

function linkHtml(label: string, url: unknown): string {
  return `<a href="${escapeHtml(safeUrl(url) ?? '#')}">${escapeHtml(label)}</a>`;
}

/**
 * Editor blocks built only from escaped text and checked URLs (no HTML from users or plugins).
 * Returns null for other block types.
 */
/** Blocks whose finished HTML the server made itself (a form for a page template). Keyed by object so stored JSON can never claim it. */
const serverRendered = new WeakMap<object, string>();

/** A block that renders as this already-safe HTML, whichever renderer shows it. */
export function serverRenderedBlock(html: string): TipTapNode {
  const node: TipTapNode = { type: 'serverHtml' };
  serverRendered.set(node, html);
  return node;
}

export interface BlocksToHtmlOptions {
  /** Embeds load only after a click (owner default ON; global setting + per-post override resolved by the caller). */
  embedsClickToLoad?: boolean;
  /** Precomputed heading anchors for the whole document (see headingAnchors); computed when omitted. */
  headingAnchors?: HeadingAnchor[];
}

export function renderLayoutBlockHtml(b: TipTapNode, options: BlocksToHtmlOptions = {}): string | null {
  const ctx: FootnoteContext = { notes: [] };
  const html = renderLayoutBlockAt(b, 0, options, ctx);
  return html !== null && ctx.notes.length ? `${html}${footnoteSectionHtml(ctx)}` : html;
}

function renderLayoutBlockAt(b: TipTapNode, depth: number, options: BlocksToHtmlOptions = {}, ctx?: FootnoteContext): string | null {
  if (depth > MAX_RENDER_DEPTH) return '';
  const done = b && typeof b === 'object' ? serverRendered.get(b) : undefined;
  if (done !== undefined) return done;
  // Legacy attr names (block registry versions) render as their current shape.
  const attrs = b.type ? migrateBlockAttrs(b.type, b.attrs) : b.attrs;
  const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
  switch (b.type) {
    case 'image':
      return renderImageHtml(attrs);
    case 'gallery':
      return renderGalleryHtml(attrs);
    case 'button': {
      const style = attrs?.style === 'secondary' || attrs?.style === 'outline' ? attrs.style : 'primary';
      return `<p class="mayo-button mayo-button-${style}">${linkHtml(str(attrs?.label, 'Learn More'), attrs?.url)}</p>`;
    }
    case 'columns': {
      const cols = attrs?.columns === 3 ? 3 : 2;
      const items = Array.isArray(attrs?.items) ? attrs.items.slice(0, cols) : [];
      return `<div class="mayo-columns mayo-columns-${cols}">${items.map((t) => `<div>${textLines(String(t))}</div>`).join('')}</div>`;
    }
    case 'hero': {
      const title = str(attrs?.title);
      const subtitle = str(attrs?.subtitle);
      const cta = str(attrs?.ctaLabel);
      return (
        '<section class="mayo-hero">' +
        (title ? `<h2>${escapeHtml(title)}</h2>` : '') +
        (subtitle ? `<p>${textLines(subtitle)}</p>` : '') +
        (cta ? `<p>${linkHtml(cta, attrs?.ctaUrl)}</p>` : '') +
        '</section>'
      );
    }
    case 'callout': {
      const variant = attrs?.variant === 'warning' || attrs?.variant === 'success' ? attrs.variant : 'info';
      // "Note" is the title nobody chose, and these themes never showed it.
      const title = typeof attrs?.title === 'string' && attrs.title !== 'Note' ? attrs.title.trim() : '';
      return `<aside class="mayo-callout mayo-callout-${variant}">${title ? `<p class="mayo-callout-title"><strong>${escapeHtml(title)}</strong></p>` : ''}<p>${renderInlineAt(b.content, depth + 1, ctx)}</p></aside>`;
    }
    case 'codeBlock': {
      const language = typeof attrs?.language === 'string' && CODE_LANGUAGES.has(attrs.language) ? attrs.language : null;
      const code = extractPlainText(b);
      return language
        ? `<pre><code class="language-${language}">${highlightCode(code, language)}</code></pre>`
        : `<pre><code>${escapeHtml(code)}</code></pre>`;
    }
    case 'toc':
      return renderTocHtml(options.headingAnchors ?? [], attrs);
    case 'details': {
      const summary = str(attrs?.summary).trim().slice(0, 300);
      if (!summary) return '';
      const open = attrs?.open === true ? ' open' : '';
      return `<details class="mayo-details"${open}><summary>${escapeHtml(summary)}</summary>${blocksToHtmlAt(Array.isArray(b.content) ? b.content : [], depth + 1, options)}</details>`;
    }
    case 'beforeAfter': {
      const before = safeUrl(attrs?.beforeUrl);
      const after = safeUrl(attrs?.afterUrl);
      if (!before || !after) return '';
      const alt = str(attrs?.alt).trim();
      const side = (src: string, label: string, fallback: string) => {
        const name = label.trim() || fallback;
        const imgAlt = alt ? `${alt} (${name.toLowerCase()})` : name;
        return `<figure style="flex:1 1 14rem;margin:0"><img src="${escapeHtml(src)}" alt="${escapeHtml(imgAlt)}" loading="lazy" style="display:block;width:100%;height:auto" /><figcaption>${escapeHtml(name)}</figcaption></figure>`;
      };
      return `<div class="mayo-before-after" style="display:flex;flex-wrap:wrap;gap:1rem">${side(before, str(attrs?.beforeLabel), 'Before')}${side(after, str(attrs?.afterLabel), 'After')}</div>`;
    }
    case 'video':
    case 'audio': {
      const src = safeUrl(attrs?.src);
      if (!src) return '';
      const title = str(attrs?.title).trim().slice(0, 200);
      const label = title ? ` aria-label="${escapeHtml(title)}"` : '';
      const poster = b.type === 'video' && safeUrl(attrs?.poster) ? ` poster="${escapeHtml(safeUrl(attrs?.poster)!)}"` : '';
      const caption = title ? `<figcaption>${escapeHtml(title)}</figcaption>` : '';
      // preload="none": no media request until the visitor presses play. The link is the no-player fallback.
      return `<figure class="mayo-media"><${b.type} controls preload="none" style="display:block;width:100%${b.type === 'video' ? ';height:auto' : ''}" src="${escapeHtml(src)}"${poster}${label}><a href="${escapeHtml(src)}">${escapeHtml(title || `Open the ${b.type} file`)}</a></${b.type}>${caption}</figure>`;
    }
    case 'horizontalRule':
      return '<hr />';
    case 'embed':
      return renderEmbedHtml(attrs, options.embedsClickToLoad !== false);
    default:
      return null;
  }
}

/** Renders a post's TipTap blocks (JSON string or parsed array) to safe HTML. Text is always escaped. */
export function blocksToHtml(contentBlocks: string | TipTapNode[], options: BlocksToHtmlOptions = {}): string {
  try {
    const blocks = (typeof contentBlocks === 'string' ? JSON.parse(contentBlocks) : contentBlocks) as TipTapNode[];
    if (!Array.isArray(blocks)) return '';
    const ctx: FootnoteContext = { notes: [] };
    const withAnchors = options.headingAnchors ? options : { ...options, headingAnchors: headingAnchors(blocks) };
    const html = blocksToHtmlAt(blocks, 0, withAnchors, ctx);
    return ctx.notes.length ? `${html}\n${footnoteSectionHtml(ctx)}` : html;
  } catch {
    return '';
  }
}

function blocksToHtmlAt(blocks: TipTapNode[], depth: number, options: BlocksToHtmlOptions = {}, ctx?: FootnoteContext): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  try {
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          const lvl = Math.min(Math.max(Number(b.attrs?.level ?? 2), 1), 6);
          const anchor = options.headingAnchors?.find((a) => a.block === b);
          const id = anchor ? ` id="${escapeHtml(anchor.id)}"` : '';
          return `<h${lvl}${id}>${renderInlineAt(b.content, depth + 1, ctx)}</h${lvl}>`;
        }
        if (b.type === 'paragraph') {
          return `<p>${renderInlineAt(b.content, depth + 1, ctx)}</p>`;
        }
        if (b.type === 'blockquote') {
          return `<blockquote>${renderInlineAt(b.content, depth + 1, ctx)}</blockquote>`;
        }
        if (b.type === 'table') return renderTableAt(b, depth + 1, ctx);
        const layout = renderLayoutBlockAt(b, depth + 1, options, ctx);
        if (layout !== null) return layout;
        if (b.type === 'design') return renderDesignBlock(b.attrs as DesignBlockAttrs);
        if (b.type === 'pluginForm') return renderPluginForm(b.attrs);
        // Plugin output (shortcodes, the_content filters): always through the plugin allowlist.
        if (b.type === 'rawHtml') return `<div class="mayo-plugin-html">${sanitizePluginHtml(String(b.attrs?.html ?? ''), { images: true })}</div>`;
        return renderInlineAt([b], depth + 1, ctx);
      })
      .join('\n');
  } catch {
    return '';
  }
}
