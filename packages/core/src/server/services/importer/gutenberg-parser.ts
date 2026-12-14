/**
 * @module services/importer/gutenberg-parser.ts
 * @description Converts WordPress Gutenberg block markup (`<!-- wp:... -->`) and
 * classic HTML into structured TipTap JSON nodes for Mayo's block editor.
 */

export interface TipTapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TipTapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TipTapNode[];
  text?: string;
  marks?: TipTapMark[];
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Finds `<tag ...>inner</tag>` pairs, each ending at the nearest closer like a lazy regex, in linear time.
 * A lazy `<p>([\s\S]*?)<\/p>` rescans the rest of the input from every opener that has no closer, and
 * 200 KB of unclosed tags took 20 s. Here such an opener is skipped at once. With `selfClosing`, `<tag />`
 * is a match with no inner. Returns match arrays `[full, tag, attrs, inner]` with `index`.
 */
function pairedTags(html: string, names: string, selfClosing = false): RegExpMatchArray[] {
  const lastClose = new Map<string, number>();
  for (const c of html.matchAll(new RegExp(`</(${names})>`, 'gi'))) lastClose.set(c[1]!.toLowerCase(), c.index);
  const closers = new Map<string, RegExp>();
  const open = new RegExp(`<(${names})(\\s[^<>]*?)?(/)?>`, 'gi');
  const found: RegExpMatchArray[] = [];
  const add = (index: number, full: string, tag: string, attrs: string | undefined, inner: string | undefined) =>
    found.push(Object.assign([full, tag, attrs, inner], { index }) as unknown as RegExpMatchArray);
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const tag = m[1]!.toLowerCase();
    const end = m.index + m[0].length;
    if (selfClosing && m[3]) {
      add(m.index, m[0], m[1]!, m[2], undefined);
      continue;
    }
    if ((lastClose.get(tag) ?? -1) < end) continue;
    const close = closers.get(tag) ?? closers.set(tag, new RegExp(`</${tag}>`, 'gi')).get(tag)!;
    close.lastIndex = end;
    const c = close.exec(html)!;
    add(m.index, html.slice(m.index, c.index + c[0].length), m[1]!, m[2], html.slice(end, c.index));
    open.lastIndex = c.index + c[0].length;
  }
  return found;
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^<>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('mailto:')
  );
}

/**
 * Parses inline HTML (`<strong>`, `<em>`, `<code>`, `<s>`, `<a href="...">`) into TipTap text nodes.
 */
export function parseInlineHtml(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];
  const tokenRe = /<(\/?)(strong|b|em|i|code|s|del|a|br)(\s+[^<>]*)?>|([^<]+)/gi;
  const activeMarks: TipTapMark[] = [];

  for (const match of html.matchAll(tokenRe)) {
    const [, closing, rawTag, attrsStr, textChunk] = match;
    if (textChunk !== undefined) {
      const text = decodeEntities(textChunk.replace(/\s+/g, ' '));
      if (text) {
        const node: TipTapNode = { type: 'text', text };
        if (activeMarks.length > 0) {
          node.marks = activeMarks.map((m) => ({ ...m }));
        }
        nodes.push(node);
      }
      continue;
    }

    const tag = (rawTag ?? '').toLowerCase();
    if (tag === 'br') {
      nodes.push({ type: 'hardBreak' });
      continue;
    }

    const markType =
      tag === 'strong' || tag === 'b'
        ? 'bold'
        : tag === 'em' || tag === 'i'
          ? 'italic'
          : tag === 's' || tag === 'del'
            ? 'strike'
            : tag === 'code'
              ? 'code'
              : tag === 'a'
                ? 'link'
                : null;
    if (!markType) continue;

    if (closing === '/') {
      for (let i = activeMarks.length - 1; i >= 0; i--) {
        if (activeMarks[i]!.type === markType) {
          activeMarks.splice(i, 1);
          break;
        }
      }
    } else if (markType === 'link') {
      const hrefMatch = (attrsStr ?? '').match(/href=["']([^"']+)["']/i);
      const href = hrefMatch?.[1] ?? '';
      if (isSafeHref(href)) {
        activeMarks.push({ type: 'link', attrs: { href } });
      }
    } else {
      activeMarks.push({ type: markType });
    }
  }

  return nodes;
}

function parseListItems(innerHtml: string): TipTapNode[] {
  const items: TipTapNode[] = [];
  for (const m of pairedTags(innerHtml, 'li')) {
    const inline = parseInlineHtml(m[3] ?? '');
    if (inline.length > 0) {
      items.push({
        type: 'listItem',
        content: [{ type: 'paragraph', content: inline }],
      });
    }
  }
  return items;
}

function spanOf(attrs: string, name: string): number {
  const n = Number(attrs.match(new RegExp(`${name}=["']?(\\d+)`, 'i'))?.[1] ?? 1);
  return Math.min(20, Math.max(1, n || 1));
}

/** Converts `<table>` markup (core/table or classic HTML) into a TipTap table node, or null if it has no cells. */
export function parseTableHtml(html: string): TipTapNode | null {
  const rows: TipTapNode[] = [];
  for (const tr of pairedTags(html, 'tr')) {
    const cells: TipTapNode[] = [];
    for (const cell of pairedTags(tr[3] ?? '', 'th|td')) {
      const attrs = cell[2] ?? '';
      const inline = parseInlineHtml(cell[3] ?? '');
      cells.push({
        type: (cell[1] ?? '').toLowerCase() === 'th' ? 'tableHeader' : 'tableCell',
        attrs: { colspan: spanOf(attrs, 'colspan'), rowspan: spanOf(attrs, 'rowspan'), colwidth: null },
        content: [inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' }],
      });
    }
    if (cells.length > 0) rows.push({ type: 'tableRow', content: cells });
  }
  return rows.length > 0 ? { type: 'table', content: rows } : null;
}

function parseHtmlFragmentToNodes(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];

  let lastIndex = 0;
  for (const match of pairedTags(html, 'h[1-6]|p|blockquote|pre|ul|ol|hr|table|figure|img', true)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      const stray = stripTags(html.slice(lastIndex, idx));
      if (stray) {
        nodes.push({ type: 'paragraph', content: [{ type: 'text', text: stray }] });
      }
    }
    lastIndex = idx + match[0].length;

    const tag = (match[1] ?? '').toLowerCase();
    const attrs = match[2] ?? '';
    const inner = match[3] ?? '';

    if (tag.startsWith('h')) {
      const level = Math.min(6, Math.max(1, Number(tag.slice(1)) || 2));
      const inline = parseInlineHtml(inner);
      if (inline.length > 0) {
        nodes.push({ type: 'heading', attrs: { level }, content: inline });
      }
    } else if (tag === 'p') {
      const inline = parseInlineHtml(inner);
      if (inline.length > 0) {
        nodes.push({ type: 'paragraph', content: inline });
      }
    } else if (tag === 'blockquote') {
      const text = stripTags(inner);
      if (text) {
        nodes.push({
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        });
      }
    } else if (tag === 'pre') {
      const codeMatch = pairedTags(inner, 'code')[0];
      const rawCode = decodeEntities(codeMatch ? codeMatch[3] ?? '' : inner).trim();
      if (rawCode) {
        nodes.push({
          type: 'codeBlock',
          content: [{ type: 'text', text: rawCode }],
        });
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const listItems = parseListItems(inner);
      if (listItems.length > 0) {
        nodes.push({
          type: tag === 'ol' ? 'orderedList' : 'bulletList',
          content: listItems,
        });
      }
    } else if (tag === 'table' || (tag === 'figure' && /<table[\s>]/i.test(inner))) {
      const table = parseTableHtml(inner);
      if (table) nodes.push(table);
    } else if (tag === 'hr') {
      nodes.push({ type: 'horizontalRule' });
    } else if (tag === 'img' || tag === 'figure') {
      const imgSource = tag === 'img' ? match[0] : inner;
      const srcMatch = imgSource.match(/src=["']([^"']+)["']/i);
      const altMatch = imgSource.match(/alt=["']([^"']*)["']/i);
      const src = srcMatch?.[1] ?? '';
      if (src && isSafeHref(src)) {
        nodes.push({
          type: 'image',
          attrs: { src, alt: decodeEntities(altMatch?.[1] ?? '') },
        });
      }
    }
  }

  if (lastIndex < html.length) {
    const trailing = stripTags(html.slice(lastIndex));
    if (trailing) {
      nodes.push({ type: 'paragraph', content: [{ type: 'text', text: trailing }] });
    }
  }

  return nodes;
}

/**
 * Converts WordPress Gutenberg block markup (`<!-- wp:... -->`) or classic HTML
 * into an array of structured TipTap JSON nodes.
 */
export function parseGutenbergToTipTap(rawContent: string): TipTapNode[] {
  const trimmed = rawContent.trim();
  if (!trimmed) return [];

  // Fast path: classic HTML without Gutenberg block comments
  if (!trimmed.includes('<!-- wp:')) {
    const parsed = parseHtmlFragmentToNodes(trimmed);
    if (parsed.length > 0) return parsed;
    const fallback = stripTags(trimmed);
    return fallback ? [{ type: 'paragraph', content: [{ type: 'text', text: fallback }] }] : [];
  }

  const nodes: TipTapNode[] = [];
  const wpBlockRe =
    /<!--\s+wp:([a-z0-9/-]+)(?:\s+(\{[\s\S]*?\}))?\s+(\/)?-->([\s\S]*?)(?:<!--\s+\/wp:\1\s+-->|$)/gi;

  for (const match of trimmed.matchAll(wpBlockRe)) {
    const blockName = (match[1] ?? '').toLowerCase();
    const rawAttrs = match[2];
    const selfClosing = Boolean(match[3]);
    const innerHtml = match[4] ?? '';

    let attrs: Record<string, unknown> = {};
    if (rawAttrs) {
      try {
        attrs = JSON.parse(rawAttrs) as Record<string, unknown>;
      } catch {
        attrs = {};
      }
    }

    if (blockName === 'more' || blockName === 'nextpage') {
      continue;
    }
    if (blockName === 'separator' || selfClosing && blockName === 'separator') {
      nodes.push({ type: 'horizontalRule' });
      continue;
    }
    if (blockName === 'heading') {
      const level = typeof attrs.level === 'number' ? Math.min(6, Math.max(1, attrs.level)) : 2;
      const inline = parseInlineHtml(innerHtml.replace(/<\/?h[1-6][^<>]*>/gi, ''));
      if (inline.length > 0) {
        nodes.push({ type: 'heading', attrs: { level }, content: inline });
      }
      continue;
    }
    if (blockName === 'paragraph') {
      const inline = parseInlineHtml(innerHtml.replace(/<\/?p[^<>]*>/gi, ''));
      if (inline.length > 0) {
        nodes.push({ type: 'paragraph', content: inline });
      }
      continue;
    }
    if (blockName === 'image') {
      const srcMatch = innerHtml.match(/src=["']([^"']+)["']/i);
      const altMatch = innerHtml.match(/alt=["']([^"']*)["']/i);
      const src = srcMatch?.[1] ?? (typeof attrs.url === 'string' ? attrs.url : '');
      if (src && isSafeHref(src)) {
        nodes.push({
          type: 'image',
          attrs: { src, alt: decodeEntities(altMatch?.[1] ?? '') },
        });
      }
      continue;
    }
    if (blockName === 'table') {
      const table = parseTableHtml(innerHtml);
      if (table) {
        nodes.push(table);
        continue;
      }
    }
    if (blockName === 'quote' || blockName === 'pullquote') {
      const text = stripTags(innerHtml);
      if (text) {
        nodes.push({
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
        });
      }
      continue;
    }
    if (blockName === 'code') {
      const codeMatch = pairedTags(innerHtml, 'code')[0];
      const rawCode = decodeEntities(codeMatch ? codeMatch[3] ?? '' : stripTags(innerHtml)).trim();
      if (rawCode) {
        nodes.push({ type: 'codeBlock', content: [{ type: 'text', text: rawCode }] });
      }
      continue;
    }
    if (blockName === 'list') {
      const ordered = attrs.ordered === true || /<ol[\s>]/i.test(innerHtml);
      const listItems = parseListItems(innerHtml);
      if (listItems.length > 0) {
        nodes.push({
          type: ordered ? 'orderedList' : 'bulletList',
          content: listItems,
        });
      }
      continue;
    }

    // Fallback for other Gutenberg blocks (columns, group, etc.)
    const parsedInner = parseHtmlFragmentToNodes(innerHtml);
    if (parsedInner.length > 0) {
      nodes.push(...parsedInner);
    } else {
      const fallbackText = stripTags(innerHtml);
      if (fallbackText) {
        nodes.push({ type: 'paragraph', content: [{ type: 'text', text: fallbackText }] });
      }
    }
  }

  return nodes;
}
