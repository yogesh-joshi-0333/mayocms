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
        return renderInlineHtml([b]);
      })
      .join('\n');
  } catch {
    return '';
  }
}
