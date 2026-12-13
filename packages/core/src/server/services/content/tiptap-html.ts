import { renderDesignBlock, type DesignBlockAttrs } from './design-sanitizer.js';
import { sanitizePluginHtml } from './html-sanitizer.js';
import { renderPluginForm } from '../plugins/plugin-forms.js';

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

/** Renders a post's TipTap blocks (JSON string or parsed array) to safe HTML. Text is always escaped. */
export function blocksToHtml(contentBlocks: string | TipTapNode[]): string {
  try {
    const blocks = (typeof contentBlocks === 'string' ? JSON.parse(contentBlocks) : contentBlocks) as TipTapNode[];
    if (!Array.isArray(blocks)) return '';
    return blocks
      .map((b) => {
        if (b.type === 'heading') {
          const lvl = Math.min(Math.max(Number(b.attrs?.level ?? 2), 1), 6);
          return `<h${lvl}>${renderInlineHtml(b.content)}</h${lvl}>`;
        }
        if (b.type === 'paragraph') {
          return `<p>${renderInlineHtml(b.content)}</p>`;
        }
        if (b.type === 'blockquote') {
          return `<blockquote>${renderInlineHtml(b.content)}</blockquote>`;
        }
        if (b.type === 'table') return renderTableHtml(b);
        if (b.type === 'design') return renderDesignBlock(b.attrs as DesignBlockAttrs);
        if (b.type === 'pluginForm') return renderPluginForm(b.attrs);
        // Plugin output (shortcodes, the_content filters): always through the plugin allowlist.
        if (b.type === 'rawHtml') return `<div class="mayo-plugin-html">${sanitizePluginHtml(String(b.attrs?.html ?? ''))}</div>`;
        return renderInlineHtml([b]);
      })
      .join('\n');
  } catch {
    return '';
  }
}
