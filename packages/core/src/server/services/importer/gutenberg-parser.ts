/**
 * @module services/importer/gutenberg-parser.ts
 * @description Converts WordPress Gutenberg block markup (`<!-- wp:... -->`) and
 * classic HTML into structured TipTap JSON nodes for Mayo's block editor.
 */

import { normalizeEmbedUrl } from '../content/embeds.js';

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

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/** Decodes in one pass, so `&amp;lt;` (an escaped `&lt;`) stays `&lt;` instead of becoming `<`. */
function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => NAMED_ENTITIES[name] ?? '');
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
    // `<img>` and `<hr>` never have a closer, with or without the slash.
    if (selfClosing && (m[3] || tag === 'img' || tag === 'hr')) {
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
            : tag === 'u'
              ? 'underline'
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

/** Drops the white space at the start and end of a run of inline nodes (the newlines around block markup). */
function trimInline(nodes: TipTapNode[]): TipTapNode[] {
  const first = nodes[0];
  if (first?.type === 'text') first.text = first.text!.trimStart();
  const last = nodes.at(-1);
  if (last?.type === 'text') last.text = last.text!.trimEnd();
  return nodes.filter((n) => n.type !== 'text' || n.text);
}

/** Deepest list nesting kept as nested lists; deeper lists are flattened into the item text. */
const MAX_LIST_DEPTH = 10;
/** Deepest block nesting followed; deeper block comments are read as part of the HTML. */
const MAX_BLOCK_DEPTH = 32;

/** Removes `<!-- ... -->` comments in linear time (an unclosed one is kept as text). */
function stripComments(html: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const start = html.indexOf('<!--', i);
    const end = start < 0 ? -1 : html.indexOf('-->', start + 4);
    if (end < 0) return out + html.slice(i);
    out += html.slice(i, start);
    i = end + 3;
  }
}

interface Element {
  tag: string;
  start: number;
  end: number;
  inner: string;
}

/**
 * Finds the outermost `<tag>...</tag>` elements, matching each opener with its own closer by depth
 * (one stack pass, linear time). The tags in `names` count as one family, so `<ul>` inside `<ol>` works.
 */
function topLevelElements(html: string, names: string): Element[] {
  const re = new RegExp(`<(/)?(${names})(?:\\s[^<>]*)?>`, 'gi');
  const stack: { tag: string; start: number; innerStart: number }[] = [];
  const found: Element[] = [];
  for (const m of html.matchAll(re)) {
    if (!m[1]) {
      stack.push({ tag: m[2]!.toLowerCase(), start: m.index, innerStart: m.index + m[0].length });
      continue;
    }
    const open = stack.pop();
    if (open && stack.length === 0) {
      found.push({ tag: open.tag, start: open.start, end: m.index + m[0].length, inner: html.slice(open.innerStart, m.index) });
    }
  }
  return found;
}

/** `html` without the given elements (sorted, not overlapping), keeping the text around them. */
function without(html: string, elements: Element[]): string {
  let out = '';
  let pos = 0;
  for (const el of elements) {
    out += html.slice(pos, el.start);
    pos = el.end;
  }
  return out + html.slice(pos);
}

/** Converts the `<li>` items of a list into TipTap list items; a list inside an item stays nested in it. */
function parseListItems(innerHtml: string, depth = 0): TipTapNode[] {
  const items: TipTapNode[] = [];
  for (const li of topLevelElements(innerHtml, 'li')) {
    const nested = depth < MAX_LIST_DEPTH ? topLevelElements(li.inner, 'ul|ol') : [];
    const inline = trimInline(parseInlineHtml(nested.length > 0 ? without(li.inner, nested) : li.inner));
    const content: TipTapNode[] = [inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' }];
    for (const list of nested) {
      const sub = parseListItems(list.inner, depth + 1);
      if (sub.length > 0) content.push({ type: list.tag === 'ol' ? 'orderedList' : 'bulletList', content: sub });
    }
    if (inline.length > 0 || content.length > 1) items.push({ type: 'listItem', content });
  }
  return items;
}

/** Plain text split into paragraphs at blank lines (classic-editor text has no `<p>` tags). */
function textParagraphs(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];
  for (const chunk of html.split(/\n[ \t\r]*\n/)) {
    const text = stripTags(chunk);
    if (text) nodes.push({ type: 'paragraph', content: [{ type: 'text', text }] });
  }
  return nodes;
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


/** A video/audio block from imported markup: only a safe src survives, caption becomes the title. */
function mediaFileNode(kind: 'video' | 'audio', html: string, attrs: Record<string, unknown> = {}): TipTapNode | null {
  const src =
    (typeof attrs.src === 'string' && attrs.src) ||
    html.match(new RegExp(`<${kind}[^<>]*\\ssrc=["']([^"']+)["']`, 'i'))?.[1] ||
    html.match(/<source[^<>]*\ssrc=["']([^"']+)["']/i)?.[1] ||
    '';
  if (!src || !isSafeHref(src)) return null;
  const caption = stripTags(html.match(/<figcaption[^<>]*>([\s\S]*?)<\/figcaption>/i)?.[1] ?? '');
  const node: TipTapNode = { type: kind, attrs: { src, title: caption.slice(0, 200) } };
  if (kind === 'video') {
    const poster = html.match(/<video[^<>]*\sposter=["']([^"']+)["']/i)?.[1] ?? '';
    if (poster && isSafeHref(poster)) node.attrs!.poster = poster;
  }
  return node;
}

/** A details block: the summary line plus the blocks inside (summary itself removed). */
function detailsNode(innerHtml: string, content?: TipTapNode[]): TipTapNode {
  const summary = stripTags(innerHtml.match(/<summary[^<>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? '') || 'Show more';
  const blocks = content ?? parseHtmlFragmentToNodes(innerHtml.replace(/<summary[^<>]*>[\s\S]*?<\/summary>/i, ''));
  return {
    type: 'details',
    attrs: { summary: summary.slice(0, 300), open: false },
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph', content: [] }],
  };
}

function parseHtmlFragmentToNodes(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];

  let lastIndex = 0;
  const lists = new Map(topLevelElements(html, 'ul|ol').map((el) => [el.start, el]));
  for (const match of pairedTags(html, 'h[1-6]|p|blockquote|pre|ul|ol|hr|table|figure|img|details|video|audio', true)) {
    const idx = match.index ?? 0;
    if (idx < lastIndex) continue;
    if (idx > lastIndex) nodes.push(...textParagraphs(html.slice(lastIndex, idx)));

    const tag = (match[1] ?? '').toLowerCase();
    // A list ends at its own closer, not at the closer of a list nested in it.
    const list = tag === 'ul' || tag === 'ol' ? lists.get(idx) : undefined;
    const inner = list ? list.inner : match[3] ?? '';
    lastIndex = list ? list.end : idx + match[0].length;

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
      // A picture is a block here, so one inside the paragraph follows it.
      for (const [img] of inner.matchAll(/<img\s[^<>]*>/gi)) nodes.push(...parseHtmlFragmentToNodes(img));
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
    } else if (tag === 'details') {
      nodes.push(detailsNode(inner));
    } else if (tag === 'video' || tag === 'audio') {
      const node = mediaFileNode(tag, match[0]);
      if (node) nodes.push(node);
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

  if (lastIndex < html.length) nodes.push(...textParagraphs(html.slice(lastIndex)));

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
  renderRange(trimmed, 0, trimmed.length, parseBlockTree(trimmed), nodes);
  return nodes;
}

interface Block {
  name: string;
  attrs: Record<string, unknown>;
  selfClosing: boolean;
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
  children: Block[];
}

const BLOCK_COMMENT = /^<!--\s+(\/)?wp:([a-z0-9/-]+)(?:\s+(\{[\s\S]*\}))?\s*(\/)?\s*$/i;

function parseBlockAttrs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Reads the block comments into a tree, matching each opener with its own closer by depth. Comments are
 * found with indexOf, so this is linear time. A closer with no open block is ignored; a block left open
 * ends where the block around it ends (or at the end of the post).
 */
function parseBlockTree(src: string): Block[] {
  const root: Block[] = [];
  const stack: Block[] = [];
  let ignored = 0;
  let i = 0;
  for (;;) {
    const start = src.indexOf('<!--', i);
    const close = start < 0 ? -1 : src.indexOf('-->', start + 4);
    if (close < 0) break;
    i = close + 3;
    const m = BLOCK_COMMENT.exec(src.slice(start, close));
    if (!m) continue;
    const name = m[2]!.toLowerCase().replace(/^core\//, '');
    if (m[1]) {
      if (ignored > 0) {
        ignored--;
        continue;
      }
      let at = stack.length - 1;
      while (at >= 0 && stack[at]!.name !== name) at--;
      if (at < 0) continue;
      const closed = stack.splice(at);
      for (const b of closed) {
        b.innerEnd = start;
        b.end = start;
      }
      closed[0]!.end = i;
      continue;
    }
    const selfClosing = Boolean(m[4]);
    if (!selfClosing && stack.length >= MAX_BLOCK_DEPTH) {
      ignored++;
      continue;
    }
    const block: Block = { name, attrs: parseBlockAttrs(m[3]), selfClosing, start, end: i, innerStart: i, innerEnd: i, children: [] };
    (stack.at(-1)?.children ?? root).push(block);
    if (!selfClosing) stack.push(block);
  }
  for (const b of stack) {
    b.innerEnd = src.length;
    b.end = src.length;
  }
  return root;
}

/** Converts `src[from, to)`: the blocks in it and the HTML or plain text between them. */
function renderRange(src: string, from: number, to: number, blocks: Block[], nodes: TipTapNode[]): void {
  let pos = from;
  for (const block of blocks) {
    if (block.start > pos) nodes.push(...parseHtmlFragmentToNodes(stripComments(src.slice(pos, block.start))));
    renderBlock(src, block, nodes);
    pos = Math.max(pos, block.end);
  }
  if (to > pos) nodes.push(...parseHtmlFragmentToNodes(stripComments(src.slice(pos, to))));
}

function renderBlock(source: string, block: Block, nodes: TipTapNode[]): void {
  const { name: blockName, attrs, selfClosing } = block;
  const innerHtml = source.slice(block.innerStart, block.innerEnd);

  if (blockName === 'more' || blockName === 'nextpage') {
    return;
  }
  if (blockName === 'separator' || (selfClosing && blockName === 'separator')) {
    nodes.push({ type: 'horizontalRule' });
    return;
  }
  if (blockName === 'heading') {
    const level = typeof attrs.level === 'number' ? Math.min(6, Math.max(1, attrs.level)) : 2;
    const inline = trimInline(parseInlineHtml(innerHtml.replace(/<\/?h[1-6][^<>]*>/gi, '')));
    if (inline.length > 0) {
      nodes.push({ type: 'heading', attrs: { level }, content: inline });
    }
    return;
  }
  if (blockName === 'paragraph') {
    const inline = trimInline(parseInlineHtml(innerHtml.replace(/<\/?p[^<>]*>/gi, '')));
    if (inline.length > 0) {
      nodes.push({ type: 'paragraph', content: inline });
    }
    return;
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
    return;
  }
  if (blockName === 'table') {
    const table = parseTableHtml(innerHtml);
    if (table) {
      nodes.push(table);
      return;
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
    return;
  }
  if (blockName === 'code') {
    const codeMatch = pairedTags(innerHtml, 'code')[0];
    const rawCode = decodeEntities(codeMatch ? codeMatch[3] ?? '' : stripTags(innerHtml)).trim();
    if (rawCode) {
      nodes.push({ type: 'codeBlock', content: [{ type: 'text', text: rawCode }] });
    }
    return;
  }
  if (blockName === 'list') {
    // WordPress 6.1+ wraps each item in a list-item block; the comments are not needed to read the list.
    const html = stripComments(innerHtml);
    const outer = topLevelElements(html, 'ul|ol')[0];
    const ordered = attrs.ordered === true || outer?.tag === 'ol';
    const listItems = parseListItems(outer ? outer.inner : html);
    if (listItems.length > 0) {
      nodes.push({
        type: ordered ? 'orderedList' : 'bulletList',
        content: listItems,
      });
    }
    return;
  }

  if (blockName === 'details') {
    const inner: TipTapNode[] = [];
    if (block.children.length > 0) renderRange(source, block.innerStart, block.innerEnd, block.children, inner);
    nodes.push(detailsNode(innerHtml, inner.length > 0 ? inner : undefined));
    return;
  }
  if (blockName === 'video' || blockName === 'audio') {
    const node = mediaFileNode(blockName, innerHtml, attrs);
    if (node) nodes.push(node);
    return;
  }
  if (blockName === 'embed') {
    const url = typeof attrs.url === 'string' ? attrs.url : stripTags(innerHtml);
    if (normalizeEmbedUrl(url)) {
      nodes.push({ type: 'embed', attrs: { url, title: '' } });
    } else if (url && isSafeHref(url)) {
      // Not an allow-listed provider: keep it as a plain link, never a frame.
      nodes.push({
        type: 'paragraph',
        content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }],
      });
    }
    return;
  }

  // Containers (group, columns, column, ...) convert their inner blocks and the text between them.
  if (block.children.length > 0) {
    renderRange(source, block.innerStart, block.innerEnd, block.children, nodes);
    return;
  }

  // Fallback for other blocks without inner blocks
  const html = stripComments(innerHtml);
  const parsedInner = parseHtmlFragmentToNodes(html);
  if (parsedInner.length > 0) {
    nodes.push(...parsedInner);
  } else {
    const fallbackText = stripTags(html);
    if (fallbackText) {
      nodes.push({ type: 'paragraph', content: [{ type: 'text', text: fallbackText }] });
    }
  }
}
