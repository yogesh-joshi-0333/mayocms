/**
 * @module services/content/wp-content.ts
 * @description Post bodies for WordPress clients. A client reads HTML (`content.raw`), changes it and
 * sends it back, so nothing may be lost on the way:
 * - content that comes back unchanged keeps the stored blocks exactly;
 * - blocks HTML cannot describe (designs, columns, forms, galleries, …) travel as a numbered comment,
 *   which is turned back into the same block;
 * - everything else is read as HTML (classic or Gutenberg) into headings, lists, links, images, tables.
 */

import { decodeEntities } from './design-sanitizer.js';
import { escapeHtml, listStartAttr, renderTableHtml, sanitizeHref, type TipTapNode } from './tiptap-html.js';

const MARK_TAGS: Record<string, string> = { bold: 'strong', italic: 'em', strike: 's', underline: 'u', code: 'code' };
const TAG_MARKS: Record<string, string> = { strong: 'bold', b: 'bold', em: 'italic', i: 'italic', s: 'strike', del: 'strike', strike: 'strike', u: 'underline', code: 'code' };

// ---------------------------------------------------------------------------------------------
// Blocks -> HTML

const unset = (v: unknown) => v === null || v === undefined || v === '';
const onlyAttrs = (node: TipTapNode, allowed: string[]) => Object.entries(node.attrs ?? {}).every(([k, v]) => unset(v) || allowed.includes(k));

/** Deepest stored-block nesting described as HTML; deeper blocks travel as placeholders. */
const MAX_BLOCK_DEPTH = 100;

/** True when the HTML written for a node can be read back into the same node. */
function fits(node: TipTapNode, depth = 0): boolean {
  if (depth > MAX_BLOCK_DEPTH) return false;
  const children = node.content ?? [];
  switch (node.type) {
    case 'text':
      return (node.marks ?? []).every((m) => m.type === 'link' || m.type in MARK_TAGS);
    case 'hardBreak':
    case 'horizontalRule':
      return onlyAttrs(node, []);
    case 'paragraph':
      return onlyAttrs(node, []) && children.every((c) => (c.type === 'text' || c.type === 'hardBreak') && fits(c, depth + 1));
    case 'heading':
      return onlyAttrs(node, ['level']) && children.every((c) => (c.type === 'text' || c.type === 'hardBreak') && fits(c, depth + 1));
    case 'blockquote':
      return onlyAttrs(node, []) && children.every((c) => c.type === 'paragraph' && fits(c, depth + 1));
    case 'codeBlock':
      return onlyAttrs(node, ['language']) && children.every((c) => c.type === 'text' && !c.marks?.length);
    case 'bulletList':
    case 'orderedList':
      return onlyAttrs(node, ['start']) && children.every((c) => c.type === 'listItem' && fits(c, depth + 1));
    case 'listItem':
      return onlyAttrs(node, []) && children.every((c) => ['paragraph', 'bulletList', 'orderedList'].includes(c.type ?? '') && fits(c, depth + 1));
    case 'image':
      return onlyAttrs(node, ['src', 'alt', 'title']);
    case 'table':
    case 'tableRow':
      return children.every((c) => fits(c, depth + 1));
    case 'tableCell':
    case 'tableHeader':
      return onlyAttrs(node, ['colspan', 'rowspan']) && children.length <= 1 && children.every((c) => c.type === 'paragraph' && fits(c, depth + 1));
    default:
      return false;
  }
}

function inlineHtml(nodes: TipTapNode[] = []): string {
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '<br />';
      let html = escapeHtml(node.text ?? '');
      // The first mark ends up outermost, so reading the HTML back gives the marks in the same order.
      for (const mark of [...(node.marks ?? [])].reverse()) {
        if (mark.type === 'link') html = `<a href="${escapeHtml(sanitizeHref(String(mark.attrs?.href ?? '#')))}">${html}</a>`;
        else if (MARK_TAGS[mark.type]) html = `<${MARK_TAGS[mark.type]}>${html}</${MARK_TAGS[mark.type]}>`;
      }
      return html;
    })
    .join('');
}

function blockHtml(node: TipTapNode, depth = 0): string {
  if (depth > MAX_BLOCK_DEPTH) return '';
  const children = node.content ?? [];
  switch (node.type) {
    case 'paragraph':
      return `<p>${inlineHtml(children)}</p>`;
    case 'heading': {
      const level = Math.min(Math.max(Number(node.attrs?.level ?? 2), 1), 6);
      return `<h${level}>${inlineHtml(children)}</h${level}>`;
    }
    case 'blockquote':
      return `<blockquote>${children.map((c) => blockHtml(c, depth + 1)).join('')}</blockquote>`;
    case 'codeBlock':
      return `<pre><code>${escapeHtml(children.map((c) => c.text ?? '').join(''))}</code></pre>`;
    case 'bulletList':
    case 'orderedList': {
      const tag = node.type === 'orderedList' ? 'ol' : 'ul';
      const items = children.map((li) => `<li>${(li.content ?? []).map((c) => (c.type === 'paragraph' ? inlineHtml(c.content) : blockHtml(c, depth + 1))).join('')}</li>`);
      return `<${tag}${tag === 'ol' ? listStartAttr(node) : ''}>${items.join('')}</${tag}>`;
    }
    case 'horizontalRule':
      return '<hr />';
    case 'image':
      return `<img src="${escapeHtml(String(node.attrs?.src ?? ''))}" alt="${escapeHtml(String(node.attrs?.alt ?? ''))}" />`;
    case 'table':
      return renderTableHtml(node);
    default:
      return '';
  }
}

export function toEditableHtml(blocks: TipTapNode[]): string {
  return blocks.map((block, index) => (fits(block) ? blockHtml(block) : `<!-- mayo:block ${index} -->`)).join('\n');
}

// ---------------------------------------------------------------------------------------------
// HTML -> blocks

interface Element {
  tag: string;
  attrs: string;
  children: Array<Element | string>;
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'wbr', 'area', 'col', 'embed']);
/** Opening one of these ends an unclosed one of the same group. */
const AUTO_CLOSE: Record<string, string[]> = { p: ['p'], li: ['li'], tr: ['tr', 'td', 'th'], td: ['td', 'th'], th: ['td', 'th'] };
const MAX_DEPTH = 64;

/** A small forgiving HTML reader. Comments are skipped, except the block placeholders. */
function parseTree(html: string): Element {
  const root: Element = { tag: '#root', attrs: '', children: [] };
  const stack: Element[] = [root];
  // Tags never cross an unquoted "<": otherwise every "<" rescans the rest of the input (quadratic time).
  const tokens = /<!--([\s\S]*?)(?:-->|$)|<\/([a-zA-Z][\w:-]*)[^<>]*>|<([a-zA-Z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/g;
  for (const [, comment, closing, opening, attrs, text] of html.matchAll(tokens)) {
    const top = stack[stack.length - 1]!;
    if (comment !== undefined) {
      const kept = /^\s*mayo:block\s+(\d{1,5})\s*$/.exec(comment)?.[1];
      if (kept !== undefined) root.children.push({ tag: '#keep', attrs: kept, children: [] });
    } else if (closing !== undefined) {
      const tag = closing.toLowerCase();
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
    } else if (opening !== undefined) {
      const tag = opening.toLowerCase();
      const ends = AUTO_CLOSE[tag];
      // Only up to the enclosing list or table, so a nested list keeps its parent item.
      for (let i = stack.length - 1; ends && i > 0 && !['ul', 'ol', 'table'].includes(stack[i]!.tag); i--) {
        if (ends.includes(stack[i]!.tag)) stack.length = i;
      }
      const element: Element = { tag, attrs: (attrs ?? '').replace(/\/$/, ''), children: [] };
      stack[stack.length - 1]!.children.push(element);
      if (!VOID.has(tag) && !(attrs ?? '').trim().endsWith('/') && stack.length < MAX_DEPTH) stack.push(element);
    } else if (text !== undefined) {
      top.children.push(text);
    }
  }
  return root;
}

const attr = (element: Element, name: string): string => {
  const hit = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(element.attrs);
  return decodeEntities(hit?.[1] ?? hit?.[2] ?? hit?.[3] ?? '');
};

const DROPPED = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object']);
const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'hr', 'table', 'img', 'figure', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', '#keep']);

function imageBlock(element: Element): TipTapNode[] {
  const src = attr(element, 'src');
  if (!src || sanitizeHref(src) === '#') return [];
  return [{ type: 'image', attrs: { src, alt: attr(element, 'alt') } }];
}

/** Text, marks and line breaks; images found on the way are collected to follow as their own blocks. */
function inline(nodes: Array<Element | string>, images: TipTapNode[], marks: NonNullable<TipTapNode['marks']> = []): TipTapNode[] {
  const out: TipTapNode[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      const text = decodeEntities(node.replace(/[ \t\r\n]+/g, ' ')).replaceAll('&nbsp;', ' ');
      if (text) out.push({ type: 'text', text, ...(marks.length ? { marks: marks.map((m) => ({ ...m })) } : {}) });
    } else if (node.tag === 'br') {
      out.push({ type: 'hardBreak' });
    } else if (node.tag === 'img') {
      images.push(...imageBlock(node));
    } else if (!DROPPED.has(node.tag)) {
      const mark = TAG_MARKS[node.tag];
      const href = node.tag === 'a' ? attr(node, 'href') : '';
      const next = mark ? [...marks, { type: mark }] : href && sanitizeHref(href) !== '#' ? [...marks, { type: 'link', attrs: { href } }] : marks;
      out.push(...inline(node.children, images, next));
    }
  }
  return out;
}

/** Without the spaces that only come from the HTML's line breaks and indentation. */
function trimRun(run: TipTapNode[]): TipTapNode[] {
  const out = run.map((n) => ({ ...n }));
  const first = out[0];
  const last = out[out.length - 1];
  if (first?.text !== undefined) first.text = first.text.replace(/^ +/, '');
  if (last?.text !== undefined) last.text = last.text.replace(/ +$/, '');
  return out.filter((n) => n.text !== '');
}

function paragraph(run: TipTapNode[]): TipTapNode {
  const content = trimRun(run);
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

function codeText(node: Element | string): string {
  if (typeof node === 'string') return decodeEntities(node);
  return node.tag === 'br' ? '\n' : node.children.map(codeText).join('');
}

function find(element: Element, tags: string[]): Element[] {
  return element.children.flatMap((c) => (typeof c === 'string' ? [] : tags.includes(c.tag) ? [c] : find(c, tags)));
}

function list(element: Element, images: TipTapNode[]): TipTapNode {
  const items = element.children
    .filter((c): c is Element => typeof c !== 'string' && c.tag === 'li')
    .map((li) => {
      const nested = li.children.filter((c): c is Element => typeof c !== 'string' && (c.tag === 'ul' || c.tag === 'ol'));
      const own = li.children.filter((c) => !nested.includes(c as Element));
      return { type: 'listItem', content: [paragraph(inline(own, images)), ...nested.map((n) => list(n, images))] };
    });
  if (element.tag !== 'ol') return { type: 'bulletList', content: items };
  const start = Number(/\bstart\s*=\s*["']?(-?\d{1,9})\b/i.exec(element.attrs)?.[1] ?? 1);
  return { type: 'orderedList', ...(start === 1 ? {} : { attrs: { start } }), content: items };
}

function table(element: Element, images: TipTapNode[]): TipTapNode[] {
  const span = (cell: Element, name: string) => Math.min(20, Math.max(1, Number(attr(cell, name)) || 1));
  const rows = find(element, ['tr']).map((tr) => ({
    type: 'tableRow',
    content: tr.children
      .filter((c): c is Element => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th'))
      .map((cell) => ({
        type: cell.tag === 'th' ? 'tableHeader' : 'tableCell',
        attrs: { colspan: span(cell, 'colspan'), rowspan: span(cell, 'rowspan'), colwidth: null },
        content: [paragraph(inline(cell.children, images))],
      })),
  }));
  const filled = rows.filter((r) => r.content.length > 0);
  return filled.length ? [{ type: 'table', content: filled }] : [];
}

function toBlocks(nodes: Array<Element | string>, previous: TipTapNode[]): TipTapNode[] {
  const blocks: TipTapNode[] = [];
  let loose: Array<Element | string> = [];
  const add = (make: (images: TipTapNode[]) => TipTapNode[]) => {
    const images: TipTapNode[] = [];
    blocks.push(...make(images), ...images);
  };
  // Text outside any block element becomes a paragraph; blank lines separate paragraphs.
  const flush = () => {
    const pieces: Array<Array<Element | string>> = [[]];
    for (const node of loose) {
      if (typeof node !== 'string') pieces[pieces.length - 1]!.push(node);
      else node.split(/\r?\n\s*\r?\n/).forEach((part, i) => (i ? pieces.push([part]) : pieces[pieces.length - 1]!.push(part)));
    }
    loose = [];
    for (const piece of pieces) {
      add((images) => {
        const run = trimRun(inline(piece, images));
        return run.length ? [{ type: 'paragraph', content: run }] : [];
      });
    }
  };

  for (const node of nodes) {
    if (typeof node === 'string' || !BLOCK_TAGS.has(node.tag)) {
      if (typeof node === 'string' || !DROPPED.has(node.tag)) loose.push(node);
      continue;
    }
    flush();
    const tag = node.tag;
    if (tag === '#keep') {
      const kept = previous[Number(node.attrs)];
      if (kept) blocks.push(kept);
    } else if (tag === 'p') {
      add((images) => {
        const p = paragraph(inline(node.children, images));
        // A paragraph that only held an image is just the image.
        return !p.content && images.length ? [] : [p];
      });
    } else if (/^h[1-6]$/.test(tag)) {
      add((images) => [{ type: 'heading', attrs: { level: Number(tag[1]) }, content: trimRun(inline(node.children, images)) }]);
    } else if (tag === 'blockquote') {
      const inner = toBlocks(node.children, previous);
      const quoted = inner.filter((b) => b.type === 'paragraph');
      blocks.push({ type: 'blockquote', content: quoted.length ? quoted : [{ type: 'paragraph' }] }, ...inner.filter((b) => b.type !== 'paragraph'));
    } else if (tag === 'pre') {
      const text = codeText(node).replace(/^\n+|\n+$/g, '');
      blocks.push({ type: 'codeBlock', content: text ? [{ type: 'text', text }] : [] });
    } else if (tag === 'ul' || tag === 'ol') {
      add((images) => [list(node, images)]);
    } else if (tag === 'hr') {
      blocks.push({ type: 'horizontalRule' });
    } else if (tag === 'img') {
      blocks.push(...imageBlock(node));
    } else if (tag === 'table') {
      add((images) => table(node, images));
    } else {
      // figure, div and other wrappers: keep what is inside.
      blocks.push(...toBlocks(node.children, previous));
    }
  }
  flush();
  return blocks;
}

const comparable = (html: string) => html.replace(/\r\n/g, '\n').trim();

/** The blocks for HTML a WordPress client sent; `previous` are the post's stored blocks. */
export function fromEditableHtml(html: string, previous: TipTapNode[] = []): TipTapNode[] {
  if (previous.length && comparable(html) === comparable(toEditableHtml(previous))) return previous;
  return toBlocks(parseTree(html).children, previous);
}
