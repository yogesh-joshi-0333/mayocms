import { renderDesignBlock, type DesignBlockAttrs } from './design-sanitizer.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { renderPluginForm } from '../plugins/plugin-forms.js';
import { mediaSrcset } from '../../../shared/media-srcset.js';
import { renderEmbedHtml } from './embeds.js';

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

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

export function renderListItemHtml(item: TipTapNode): string {
  return renderListItemAt(item, 0);
}

function renderListItemAt(item: TipTapNode, depth: number): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  if (!Array.isArray(item.content)) return escapeHtml(extractPlainText(item));
  return item.content
    .map((child) => {
      if (child.type === 'paragraph') return renderInlineAt(child.content, depth + 1);
      if (child.type === 'bulletList') {
        return `<ul class="ap-ul">${(child.content ?? []).map((li) => `<li>${renderListItemAt(li, depth + 1)}</li>`).join('')}</ul>`;
      }
      if (child.type === 'orderedList') {
        return `<ol class="ap-ol">${(child.content ?? []).map((li) => `<li>${renderListItemAt(li, depth + 1)}</li>`).join('')}</ol>`;
      }
      return renderInlineAt([child], depth + 1);
    })
    .join('');
}

export function renderInlineHtml(nodes?: TipTapNode[]): string {
  return renderInlineAt(nodes, 0);
}

function renderInlineAt(nodes: TipTapNode[] | undefined, depth: number): string {
  if (!Array.isArray(nodes) || depth > MAX_RENDER_DEPTH) return '';
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '<br />';
      if (typeof node.text === 'string') {
        let html = escapeHtml(node.text);
        if (Array.isArray(node.marks)) {
          for (const mark of node.marks) {
            if (mark.type === 'bold') html = `<strong>${html}</strong>`;
            else if (mark.type === 'italic') html = `<em>${html}</em>`;
            else if (mark.type === 'strike') html = `<s>${html}</s>`;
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
        if (node.type === 'paragraph') return renderInlineAt(node.content, depth + 1);
        if (node.type === 'bulletList') {
          return `<ul class="ap-ul">${node.content.map((li) => `<li>${renderListItemAt(li, depth + 1)}</li>`).join('')}</ul>`;
        }
        if (node.type === 'orderedList') {
          return `<ol class="ap-ol">${node.content.map((li) => `<li>${renderListItemAt(li, depth + 1)}</li>`).join('')}</ol>`;
        }
        return renderInlineAt(node.content, depth + 1);
      }
      return '';
    })
    .join('');
}

function spanAttr(name: string, value: unknown): string {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n <= 20 ? ` ${name}="${n}"` : '';
}

function renderCellContent(cell: TipTapNode, depth: number): string {
  const content = Array.isArray(cell.content) ? cell.content : [];
  // A single paragraph (what the editor writes) renders inline, without a <p> wrapper.
  if (content.length === 1 && content[0]?.type === 'paragraph') return renderInlineAt(content[0].content, depth + 1);
  return blocksToHtmlAt(content, depth + 1);
}

/**
 * Renders a TipTap `table` node as a semantic table. A first row made only of header cells
 * becomes `<thead>` with `scope="col"`; header cells in other rows get `scope="row"`.
 */
export function renderTableHtml(table: TipTapNode): string {
  return renderTableAt(table, 0);
}

function renderTableAt(table: TipTapNode, depth: number): string {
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
        return `<${tag}${scope}${spans}>${renderCellContent(cell, depth + 1)}</${tag}>`;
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
}

export function renderLayoutBlockHtml(b: TipTapNode, options: BlocksToHtmlOptions = {}): string | null {
  return renderLayoutBlockAt(b, 0, options);
}

function renderLayoutBlockAt(b: TipTapNode, depth: number, options: BlocksToHtmlOptions = {}): string | null {
  if (depth > MAX_RENDER_DEPTH) return '';
  const done = b && typeof b === 'object' ? serverRendered.get(b) : undefined;
  if (done !== undefined) return done;
  const attrs = b.attrs;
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
      return `<div class="mayo-columns mayo-columns-${cols}">${items.map((t) => `<div>${escapeHtml(String(t))}</div>`).join('')}</div>`;
    }
    case 'hero': {
      const title = str(attrs?.title);
      const subtitle = str(attrs?.subtitle);
      const cta = str(attrs?.ctaLabel);
      return (
        '<section class="mayo-hero">' +
        (title ? `<h2>${escapeHtml(title)}</h2>` : '') +
        (subtitle ? `<p>${escapeHtml(subtitle)}</p>` : '') +
        (cta ? `<p>${linkHtml(cta, attrs?.ctaUrl)}</p>` : '') +
        '</section>'
      );
    }
    case 'callout': {
      const variant = attrs?.variant === 'warning' || attrs?.variant === 'success' ? attrs.variant : 'info';
      return `<aside class="mayo-callout mayo-callout-${variant}"><p>${renderInlineAt(b.content, depth + 1)}</p></aside>`;
    }
    case 'codeBlock':
      return `<pre><code>${escapeHtml(extractPlainText(b))}</code></pre>`;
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
    return blocksToHtmlAt(blocks, 0, options);
  } catch {
    return '';
  }
}

function blocksToHtmlAt(blocks: TipTapNode[], depth: number, options: BlocksToHtmlOptions = {}): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  try {
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          const lvl = Math.min(Math.max(Number(b.attrs?.level ?? 2), 1), 6);
          return `<h${lvl}>${renderInlineAt(b.content, depth + 1)}</h${lvl}>`;
        }
        if (b.type === 'paragraph') {
          return `<p>${renderInlineAt(b.content, depth + 1)}</p>`;
        }
        if (b.type === 'blockquote') {
          return `<blockquote>${renderInlineAt(b.content, depth + 1)}</blockquote>`;
        }
        if (b.type === 'table') return renderTableAt(b, depth + 1);
        const layout = renderLayoutBlockAt(b, depth + 1, options);
        if (layout !== null) return layout;
        if (b.type === 'design') return renderDesignBlock(b.attrs as DesignBlockAttrs);
        if (b.type === 'pluginForm') return renderPluginForm(b.attrs);
        // Plugin output (shortcodes, the_content filters): always through the plugin allowlist.
        if (b.type === 'rawHtml') return `<div class="mayo-plugin-html">${sanitizePluginHtml(String(b.attrs?.html ?? ''), { images: true })}</div>`;
        return renderInlineAt([b], depth + 1);
      })
      .join('\n');
  } catch {
    return '';
  }
}
