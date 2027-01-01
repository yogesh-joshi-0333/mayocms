/**
 * @module services/importer/gutenberg-parser.ts
 * @description Converts WordPress Gutenberg block markup (`<!-- wp:... -->`) and
 * classic HTML into structured TipTap JSON nodes for Mayo's block editor.
 */

import { normalizeEmbedUrl } from '../content/embeds.js';
import { sanitizeHref } from '../content/tiptap-html.js';
import { decodeHtml } from './html-entities.js';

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
  return decodeHtml(html.replace(/<[^<>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/** The value of the first `name="..."` in some markup; the other kind of quote may stand inside it (`alt="Anna's garden"`). */
function attrOf(html: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(html);
  return decodeHtml(m?.[1] ?? m?.[2] ?? '').trim();
}

/** The address as the site can use it, or '' for one it would not link to (`javascript:`, a path without `/`). */
function importedHref(raw: string | undefined): string {
  const href = (raw ?? '').trim().replace(/^\/\//, 'https://');
  return href === '#' || sanitizeHref(href) !== '#' ? href : '';
}

/**
 * Parses inline HTML (`<strong>`, `<em>`, `<u>`, `<code>`, `<s>`, `<a href="...">`) into TipTap text nodes.
 * Any other tag (`<span>`, `<sup>`, `<font>`) is left out and its text kept.
 */
export function parseInlineHtml(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];
  const tokenRe = /<(\/?)([a-z][a-z0-9-]*)(\s[^<>]*)?\/?>|([^<]+|<)/gi;
  const activeMarks: TipTapMark[] = [];
  let atGap = false; // kept here: reading the end of a growing text every time is slow

  for (const match of html.matchAll(tokenRe)) {
    const [, closing, rawTag, attrsStr, textChunk] = match;
    if (textChunk !== undefined) {
      const last = nodes.at(-1);
      // White space counts once, and not at all at the start of a line.
      const text = decodeHtml(textChunk.replace(/\s+/g, ' ').replace(/^ /, atGap ? '' : ' '));
      if (text) atGap = text.endsWith(' ');
      if (last?.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(activeMarks)) {
        last.text += text; // a tag without a meaning here does not split the text
      } else if (text) {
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
      atGap = true;
      continue;
    }

    const markType =
      tag === 'strong' || tag === 'b'
        ? 'bold'
        : tag === 'em' || tag === 'i'
          ? 'italic'
          : tag === 's' || tag === 'del' || tag === 'strike'
            ? 'strike'
            : tag === 'u' || tag === 'ins'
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
      const href = importedHref(attrOf(attrsStr ?? '', 'href'));
      if (href) {
        activeMarks.push({ type: 'link', attrs: { href } });
      }
    } else {
      activeMarks.push({ type: markType });
    }
  }

  return nodes;
}

/** Drops the white space and line breaks at the start and end of a run of inline nodes (the newlines around block markup). */
function trimInline(all: TipTapNode[]): TipTapNode[] {
  const blank = (n: TipTapNode) => n.type === 'hardBreak' || (n.type === 'text' && !n.text?.trim());
  let from = 0;
  let to = all.length;
  while (from < to && blank(all[from]!)) from++;
  while (to > from && blank(all[to - 1]!)) to--;
  const nodes = all.slice(from, to);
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
  /** The opening tag as written. */
  open: string;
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
  const stack: { tag: string; open: string; start: number; innerStart: number }[] = [];
  const found: Element[] = [];
  for (const m of html.matchAll(re)) {
    if (!m[1]) {
      stack.push({ tag: m[2]!.toLowerCase(), open: m[0], start: m.index, innerStart: m.index + m[0].length });
      continue;
    }
    const open = stack.pop();
    if (open && stack.length === 0) {
      found.push({ tag: open.tag, open: open.open, start: open.start, end: m.index + m[0].length, inner: html.slice(open.innerStart, m.index) });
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

/** A list with its first number, when that is not 1 (`<ol start="4">`). */
function listNode(ordered: boolean, openingTag: string, content: TipTapNode[]): TipTapNode {
  if (!ordered) return { type: 'bulletList', content };
  const start = Number(/\sstart\s*=\s*["']?(-?\d{1,9})\b/i.exec(openingTag)?.[1] ?? 1);
  return { type: 'orderedList', ...(start === 1 ? {} : { attrs: { start } }), content };
}

/** The paragraphs and lists of a quote, its source as the last line; anything else in it (a picture) follows the quote. */
function quoteNodes(html: string): TipTapNode[] {
  const plain = stripComments(html);
  const inner = (topLevelElements(plain, 'blockquote')[0]?.inner ?? plain).replace(/<cite[^<>]*>\s*[—–-]?\s*/gi, '<p>— ').replace(/<\/cite>/gi, '</p>');
  const blocks = parseHtmlFragmentToNodes(inner).map((b) => (b.type === 'heading' ? { type: 'paragraph', content: b.content } : b));
  const inQuote = (b: TipTapNode) => ['paragraph', 'bulletList', 'orderedList'].includes(b.type);
  const quoted = blocks.filter(inQuote);
  return [...(quoted.length > 0 ? [{ type: 'blockquote', content: quoted }] : []), ...blocks.filter((b) => !inQuote(b))];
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
      if (sub.length > 0) content.push(listNode(list.tag === 'ol', list.open, sub));
    }
    if (inline.length > 0 || content.length > 1) items.push({ type: 'listItem', content });
  }
  return items;
}

/** Text outside any known block, split into paragraphs at blank lines (classic-editor text has no `<p>` tags) and at boxes like `<div>`. */
function textParagraphs(html: string): TipTapNode[] {
  const nodes: TipTapNode[] = [];
  for (const chunk of html.split(/\n[ \t\r]*\n|<\/?(?:address|article|aside|center|dd|div|dl|dt|figcaption|figure|footer|form|header|main|nav|section)(?:\s[^<>]*)?>/i)) {
    const inline = trimInline(parseInlineHtml(chunk));
    if (inline.some((n) => n.type === 'text')) nodes.push({ type: 'paragraph', content: inline });
  }
  return nodes;
}

/** The first picture in some markup. The site shows the description under a picture, so a caption takes its place. */
function imageNode(html: string, address = ''): TipTapNode | null {
  const src = importedHref(attrOf(html, 'src') || address);
  const caption = stripTags(pairedTags(html, 'figcaption')[0]?.[3] ?? '');
  return src ? { type: 'image', attrs: { src, alt: caption || attrOf(html, 'alt') } } : null;
}

/** The caption of something without a place for one here (a table): a paragraph under it. */
function captionParagraph(html: string): TipTapNode[] {
  const inline = trimInline(parseInlineHtml(pairedTags(html, 'figcaption|caption')[0]?.[3] ?? ''));
  return inline.length > 0 ? [{ type: 'paragraph', content: inline }] : [];
}

/** Every picture inside a run of text: a picture is a block here, so it follows the paragraph it stood in. */
function picturesIn(html: string): TipTapNode[] {
  return [...html.matchAll(/<img\s[^<>]*>/gi)].flatMap(([img]) => imageNode(img) ?? []);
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
  // The file is on the player itself or on a <source> inside it: the first one either way.
  const src = importedHref((typeof attrs.src === 'string' && attrs.src) || attrOf(html, 'src'));
  if (!src) return null;
  const caption = stripTags(html.match(/<figcaption[^<>]*>([\s\S]*?)<\/figcaption>/i)?.[1] ?? '');
  const node: TipTapNode = { type: kind, attrs: { src, title: caption.slice(0, 200) } };
  if (kind === 'video') {
    const poster = importedHref(attrOf(html, 'poster'));
    if (poster) node.attrs!.poster = poster;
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
      const inline = trimInline(parseInlineHtml(inner));
      if (inline.length > 0) {
        nodes.push({ type: 'paragraph', content: inline });
      }
      nodes.push(...picturesIn(inner));
    } else if (tag === 'blockquote') {
      nodes.push(...quoteNodes(inner));
    } else if (tag === 'pre') {
      const codeMatch = pairedTags(inner, 'code')[0];
      const rawCode = decodeHtml(codeMatch ? codeMatch[3] ?? '' : inner).trim();
      if (rawCode) {
        nodes.push({
          type: 'codeBlock',
          content: [{ type: 'text', text: rawCode }],
        });
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const listItems = parseListItems(inner);
      if (listItems.length > 0) {
        nodes.push(listNode(tag === 'ol', match[0].slice(0, match[0].indexOf('>') + 1), listItems));
      }
    } else if (tag === 'table' || (tag === 'figure' && /<table[\s>]/i.test(inner))) {
      const table = parseTableHtml(inner);
      if (table) nodes.push(table, ...captionParagraph(inner));
    } else if (tag === 'details') {
      nodes.push(detailsNode(inner));
    } else if (tag === 'video' || tag === 'audio') {
      const node = mediaFileNode(tag, match[0]);
      if (node) nodes.push(node);
    } else if (tag === 'hr') {
      nodes.push({ type: 'horizontalRule' });
    } else if (tag === 'img' || tag === 'figure') {
      const image = imageNode(tag === 'img' ? match[0] : inner);
      if (image) nodes.push(image);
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
  // A script's text is not something to read.
  const trimmed = without(rawContent, topLevelElements(rawContent, 'script|style')).trim();
  if (!trimmed) return [];

  // Fast path: classic HTML without Gutenberg block comments
  if (!trimmed.includes('<!-- wp:')) {
    const parsed = parseHtmlFragmentToNodes(stripComments(trimmed)); // `<!--more-->` and other notes in the text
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
    nodes.push(...picturesIn(innerHtml));
    return;
  }
  if (blockName === 'image') {
    const image = imageNode(innerHtml, typeof attrs.url === 'string' ? attrs.url : '');
    if (image) nodes.push(image);
    return;
  }
  if (blockName === 'gallery') {
    const images = picturesIn(innerHtml).map((n) => ({ url: n.attrs!.src, alt: n.attrs!.alt }));
    if (images.length > 0) {
      nodes.push({ type: 'gallery', attrs: { images } });
      return;
    }
  }
  if (blockName === 'button') {
    const label = stripTags(innerHtml);
    const url = importedHref(attrOf(innerHtml, 'href'));
    if (label && url) nodes.push({ type: 'button', attrs: { label, url, style: /\bis-style-outline\b/.test(innerHtml) ? 'outline' : 'primary' } });
    else if (label) nodes.push({ type: 'paragraph', content: [{ type: 'text', text: label }] });
    return;
  }
  if (blockName === 'file') {
    // The name of the file, as a link; the second link is only its download button.
    const link = topLevelElements(innerHtml, 'a')[0];
    const inline = link ? parseInlineHtml(`${link.open}${link.inner}</a>`) : [];
    if (inline.length > 0) nodes.push({ type: 'paragraph', content: inline });
    return;
  }
  if (blockName === 'table') {
    const table = parseTableHtml(innerHtml);
    if (table) {
      nodes.push(table, ...captionParagraph(innerHtml));
      return;
    }
  }
  if (blockName === 'quote' || blockName === 'pullquote') {
    nodes.push(...quoteNodes(innerHtml));
    return;
  }
  if (blockName === 'code') {
    const codeMatch = pairedTags(innerHtml, 'code')[0];
    const rawCode = decodeHtml(codeMatch ? codeMatch[3] ?? '' : stripTags(innerHtml)).trim();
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
      nodes.push(listNode(ordered, outer?.open ?? '', listItems));
    }
    return;
  }

  if (blockName === 'details') {
    const inner: TipTapNode[] = [];
    // The summary is the title of the block, not its first paragraph.
    const afterSummary = innerHtml.search(/<\/summary>/i);
    const from = block.innerStart + (afterSummary < 0 ? 0 : afterSummary + '</summary>'.length);
    if (block.children.length > 0) renderRange(source, from, block.innerEnd, block.children, inner);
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
      const title = stripTags(pairedTags(innerHtml, 'figcaption')[0]?.[3] ?? '').slice(0, 200);
      nodes.push({ type: 'embed', attrs: { url, title } });
    } else if (importedHref(url)) {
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
