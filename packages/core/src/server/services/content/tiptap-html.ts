import { renderDesignBlock, type DesignBlockAttrs } from './design-sanitizer.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { renderPluginForm } from '../plugins/plugin-forms.js';
import { mediaSrcset } from '../../../shared/media-srcset.js';
import { CORE_BLOCKS, getBlockDefinition } from '../../../shared/block-registry.js';

export interface TipTapNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export function extractPlainText(node: TipTapNode): string {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  return node.content.map(extractPlainText).join('');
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
  if (!Array.isArray(item.content)) return escapeHtml(extractPlainText(item));
  return item.content
    .map((child) => {
      if (child.type === 'paragraph') return renderInlineHtml(child.content);
      if (child.type === 'bulletList') {
        return `<ul class="ap-ul">${(child.content ?? []).map((li) => `<li>${renderListItemHtml(li)}</li>`).join('')}</ul>`;
      }
      if (child.type === 'orderedList') {
        return `<ol class="ap-ol">${(child.content ?? []).map((li) => `<li>${renderListItemHtml(li)}</li>`).join('')}</ol>`;
      }
      return renderInlineHtml([child]);
    })
    .join('');
}

export function renderInlineHtml(nodes?: TipTapNode[]): string {
  if (!Array.isArray(nodes)) return '';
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
        if (node.type === 'paragraph') return renderInlineHtml(node.content);
        if (node.type === 'bulletList') {
          return `<ul class="ap-ul">${node.content.map((li) => `<li>${renderListItemHtml(li)}</li>`).join('')}</ul>`;
        }
        if (node.type === 'orderedList') {
          return `<ol class="ap-ol">${node.content.map((li) => `<li>${renderListItemHtml(li)}</li>`).join('')}</ol>`;
        }
        return renderInlineHtml(node.content);
      }
      return '';
    })
    .join('');
}

function spanAttr(name: string, value: unknown): string {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 && n <= 20 ? ` ${name}="${n}"` : '';
}

function renderCellContent(cell: TipTapNode): string {
  const content = Array.isArray(cell.content) ? cell.content : [];
  // A single paragraph (what the editor writes) renders inline, without a <p> wrapper.
  if (content.length === 1 && content[0]?.type === 'paragraph') return renderInlineHtml(content[0].content);
  return blocksToHtml(content);
}

/**
 * Renders a TipTap `table` node as a semantic table. A first row made only of header cells
 * becomes `<thead>` with `scope="col"`; header cells in other rows get `scope="row"`.
 */
export function renderTableHtml(table: TipTapNode): string {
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
        return `<${tag}${scope}${spans}>${renderCellContent(cell)}</${tag}>`;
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
  const alt = typeof attrs?.alt === 'string' ? attrs.alt : '';
  const responsive = mediaSrcset(src);
  const srcset = responsive ? ` srcset="${escapeHtml(responsive.srcset)}" sizes="${escapeHtml(responsive.sizes)}"` : '';
  const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : '';
  return `<figure class="mayo-figure"><img src="${escapeHtml(src)}"${srcset} alt="${escapeHtml(alt)}" loading="lazy" />${caption}</figure>`;
}

function renderGalleryHtml(attrs: Record<string, unknown> | undefined): string {
  const images = Array.isArray(attrs?.images) ? (attrs.images as Array<{ url?: unknown; alt?: unknown }>) : [];
  const items = images
    .map((img) => {
      const src = safeUrl(img?.url);
      if (!src) return '';
      const alt = typeof img.alt === 'string' ? img.alt : '';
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

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

/**
 * Renderer dispatch, keyed by block type. Every core block in the registry
 * (`src/shared/block-registry.ts`) has an entry here — the contract test fails otherwise —
 * plus `pluginForm`, an internal block the server creates while rendering a plugin page
 * (never stored; the validator rejects it in post JSON). Plugin blocks themselves are
 * shortcode paragraphs that expand to `rawHtml`/`pluginForm`; they are not registry blocks.
 * Text is always escaped and URLs checked, whichever entry runs.
 */
const BLOCK_RENDERERS: Record<string, (b: TipTapNode) => string> = {
  heading: (b) => {
    const lvl = Math.min(Math.max(Number(b.attrs?.level ?? 2), 1), 6);
    return `<h${lvl}>${renderInlineHtml(b.content)}</h${lvl}>`;
  },
  paragraph: (b) => `<p>${renderInlineHtml(b.content)}</p>`,
  blockquote: (b) => `<blockquote>${renderInlineHtml(b.content)}</blockquote>`,
  table: (b) => renderTableHtml(b),
  image: (b) => renderImageHtml(b.attrs),
  gallery: (b) => renderGalleryHtml(b.attrs),
  button: (b) => {
    const style = b.attrs?.style === 'secondary' || b.attrs?.style === 'outline' ? b.attrs.style : 'primary';
    return `<p class="mayo-button mayo-button-${style}">${linkHtml(str(b.attrs?.label, 'Learn More'), b.attrs?.url)}</p>`;
  },
  columns: (b) => {
    const cols = b.attrs?.columns === 3 ? 3 : 2;
    const items = Array.isArray(b.attrs?.items) ? b.attrs.items.slice(0, cols) : [];
    return `<div class="mayo-columns mayo-columns-${cols}">${items.map((t) => `<div>${escapeHtml(String(t))}</div>`).join('')}</div>`;
  },
  hero: (b) => {
    const title = str(b.attrs?.title);
    const subtitle = str(b.attrs?.subtitle);
    const cta = str(b.attrs?.ctaLabel);
    return (
      '<section class="mayo-hero">' +
      (title ? `<h2>${escapeHtml(title)}</h2>` : '') +
      (subtitle ? `<p>${escapeHtml(subtitle)}</p>` : '') +
      (cta ? `<p>${linkHtml(cta, b.attrs?.ctaUrl)}</p>` : '') +
      '</section>'
    );
  },
  callout: (b) => {
    const variant = b.attrs?.variant === 'warning' || b.attrs?.variant === 'success' ? b.attrs.variant : 'info';
    return `<aside class="mayo-callout mayo-callout-${variant}"><p>${renderInlineHtml(b.content)}</p></aside>`;
  },
  codeBlock: (b) => `<pre><code>${escapeHtml(extractPlainText(b))}</code></pre>`,
  horizontalRule: () => '<hr />',
  design: (b) => renderDesignBlock(b.attrs as DesignBlockAttrs),
  pluginForm: (b) => renderPluginForm(b.attrs),
  // Plugin output (shortcodes, the_content filters): always through the plugin allowlist.
  rawHtml: (b) =>
    `<div class="mayo-plugin-html">${sanitizePluginHtml(String(b.attrs?.html ?? ''), { images: true })}</div>`,
  // Inline and structural blocks render through the inline renderer, as before the registry:
  // lists and list items, text and line breaks, table parts outside a table, and a form block
  // (forms are rendered by the caller, which swaps in a server-rendered block; on its own a
  // form block has no inline content and renders as nothing).
  bulletList: (b) => renderInlineHtml([b]),
  orderedList: (b) => renderInlineHtml([b]),
  listItem: (b) => renderInlineHtml([b]),
  text: (b) => renderInlineHtml([b]),
  hardBreak: (b) => renderInlineHtml([b]),
  form: (b) => renderInlineHtml([b]),
  tableRow: (b) => renderInlineHtml([b]),
  tableHeader: (b) => renderInlineHtml([b]),
  tableCell: (b) => renderInlineHtml([b]),
};

/** Block types the renderer dispatch covers: every core block, plus internal `pluginForm`. */
export const RENDERED_BLOCK_TYPES: ReadonlySet<string> = new Set(Object.keys(BLOCK_RENDERERS));

/** Core blocks that render standalone as layout blocks, from the registry flags. */
export const LAYOUT_BLOCK_TYPES: ReadonlySet<string> = new Set(
  CORE_BLOCKS.filter((b) => b.supports.layoutRenderer).map((b) => b.name),
);

export function renderLayoutBlockHtml(b: TipTapNode): string | null {
  const done = b && typeof b === 'object' ? serverRendered.get(b) : undefined;
  if (done !== undefined) return done;
  if (!b.type || !getBlockDefinition(b.type)?.supports.layoutRenderer) return null;
  return BLOCK_RENDERERS[b.type]?.(b) ?? null;
}

/** Renders a post's TipTap blocks (JSON string or parsed array) to safe HTML. Text is always escaped. */
export function blocksToHtml(contentBlocks: string | TipTapNode[]): string {
  try {
    const blocks = (typeof contentBlocks === 'string' ? JSON.parse(contentBlocks) : contentBlocks) as TipTapNode[];
    if (!Array.isArray(blocks)) return '';
    return blocks
      .map((b) => {
        const done = b && typeof b === 'object' ? serverRendered.get(b) : undefined;
        if (done !== undefined) return done;
        const render = b.type ? BLOCK_RENDERERS[b.type] : undefined;
        // Unknown blocks (a newer Mayo's, a plugin's) render their inline text, never raw HTML.
        return render ? render(b) : renderInlineHtml([b]);
      })
      .join('\n');
  } catch {
    return '';
  }
}
