/**
 * @module services/importer/markdown.ts
 * @description Markdown to editor blocks: the everyday syntax of blogs and notes (and what Mayo's own Markdown export writes).
 * Every search either moves on or is remembered as hopeless, so a broken file of megabytes stays fast.
 */
import { sanitizeHref } from '../content/tiptap-html.js';
import { parseGutenbergToTipTap } from './gutenberg-parser.js';
import { decodeHtml } from './html-entities.js';

type Mark = { type: string; attrs?: Record<string, string> };
/** `image` is only used while reading: a picture is a block of its own in Mayo. */
type Inline = { type: 'text'; text: string; marks?: Mark[] } | { type: 'hardBreak' } | { type: 'image'; attrs: { src: string; alt: string } };
type Block = Record<string, unknown> & { type: string };

const MAX_DEPTH = 8;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const LINK = /(!?)\[((?:[^[\]\\]|\\.|!?\[[^[\]]*\](?:\([^()\s]*\))?)*)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))*)>?(?:\s+("[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/y;
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/y;
const BARE_URL = /https?:\/\/[^\s<>"'`*\\]+/y;
const BREAK_TAG = /<br\s*\/?>/iy;
const TAG = /<(?:!--[^>]*--|\/?[a-z][^<>]*)>/iy;
const ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/iy;

const at = (re: RegExp, text: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i;
  return re.exec(text);
};

/** HTML inside another format, through the parser of the WordPress import. Script and frame bodies never survive, not even as text. */
export function htmlToBlocks(html: string): Block[] {
  return parseGutenbergToTipTap(html.replace(/<(script|style|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')) as unknown as Block[];
}

function readInline(text: string, marks: Mark[] = [], depth = 0, hopeless = new Set<string>()): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf, ...(marks.length ? { marks } : {}) });
    buf = '';
  };
  const within = (inner: string, ...extra: Mark[]) => {
    flush();
    out.push(...readInline(inner, [...marks, ...extra.filter((e) => !marks.some((m) => m.type === e.type))], depth + 1));
  };
  /** Where the closing run of `*`, `_` or `~` starts, or -1. */
  const closing = (c: string, size: number, from: number): number => {
    if (hopeless.has(c + size)) return -1;
    for (let j = text.indexOf(c, from); j !== -1; j = text.indexOf(c, j)) {
      let end = j;
      while (text[end] === c) end++;
      const run = end - j;
      const fits = size === 1 ? run % 2 === 1 : run >= size;
      if (fits && !/[\s\\]/.test(text[j - 1]!) && (c !== '_' || !WORD.test(text[end] ?? ' '))) return end - size;
      j = end;
    }
    hopeless.add(c + size);
    return -1;
  };

  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (c === '\\' && text[i + 1] && PUNCTUATION.test(text[i + 1]!)) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (c === '\n') {
      // Asked of `text`, not of `buf`: reading the end of a growing string costs its whole length every time.
      const slash = text[i - 1] === '\\' && text[i - 2] !== '\\';
      if (slash || text.endsWith('  ', i)) {
        buf = (slash ? buf.slice(0, -1) : buf).trimEnd();
        flush();
        out.push({ type: 'hardBreak' });
      } else if (buf && text[i - 1] !== ' ') buf += ' ';
      else if (!buf && out.length) buf = ' ';
      i++;
      continue;
    }
    if (c === '`') {
      let end = i;
      while (text[end] === '`') end++;
      const fence = text.slice(i, end);
      let close = hopeless.has(fence) ? -1 : text.indexOf(fence, end);
      while (close !== -1 && (text[close + fence.length] === '`' || text[close - 1] === '`')) {
        while (text[close] === '`') close++;
        close = text.indexOf(fence, close);
      }
      if (close === -1) {
        hopeless.add(fence);
        buf += fence;
        i = end;
      } else {
        flush();
        const code = text.slice(end, close).replace(/\n/g, ' ');
        out.push({ type: 'text', text: code.trim() ? code.replace(/^ (.*`.*) $/, '$1') : code, marks: [...marks, { type: 'code' }] });
        i = close + fence.length;
      }
      continue;
    }
    if (depth < MAX_DEPTH && (c === '[' || (c === '!' && text[i + 1] === '['))) {
      const m = at(LINK, text, i);
      if (m) {
        const href = sanitizeHref(m[3]!);
        if (m[1]) {
          flush();
          const alt = readInline(m[2]!, [], MAX_DEPTH).map((n) => ('text' in n ? n.text : '')).join('');
          if (href !== '#') out.push({ type: 'image', attrs: { src: href, alt: alt || (m[4] ?? '').slice(1, -1) } });
          else buf += alt;
        } else if (href === '#') within(m[2]!);
        else within(m[2]!, { type: 'link', attrs: { href } });
        i += m[0].length;
        continue;
      }
    }
    if (c === '<') {
      const link = at(AUTOLINK, text, i);
      const br = link ? null : at(BREAK_TAG, text, i);
      const tag = link ?? br ?? at(TAG, text, i);
      if (tag) {
        if (link && sanitizeHref(link[1]!) !== '#') {
          flush();
          out.push({ type: 'text', text: link[1]!.replace(/^mailto:/, ''), marks: [...marks.filter((m) => m.type !== 'link'), { type: 'link', attrs: { href: link[1]! } }] });
        } else if (br) {
          flush();
          out.push({ type: 'hardBreak' });
        }
        i += tag[0].length;
        continue;
      }
    }
    if (c === '&') {
      const m = at(ENTITY, text, i);
      if (m) {
        buf += decodeHtml(m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (c === 'h' && !marks.some((m) => m.type === 'link') && !WORD.test(text[i - 1] ?? ' ')) {
      const url = at(BARE_URL, text, i)?.[0].replace(/[.,:;!?)\]}_~]+$/, '');
      if (url && url.length > 8) {
        flush();
        out.push({ type: 'text', text: url, marks: [...marks, { type: 'link', attrs: { href: url } }] });
        i += url.length;
        continue;
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      let run = 1;
      while (text[i + run] === c) run++;
      const open = run <= 3 && depth < MAX_DEPTH && !/\s/.test(text[i + run] ?? ' ') && (c !== '_' || !WORD.test(text[i - 1] ?? ' ')) && (c !== '~' || run === 2);
      const end = open ? closing(c, run, i + run) : -1;
      if (end > i) {
        const extra = c === '~' ? [{ type: 'strike' }] : run === 1 ? [{ type: 'italic' }] : run === 2 ? [{ type: 'bold' }] : [{ type: 'bold' }, { type: 'italic' }];
        within(text.slice(i + run, end), ...extra);
        i = end + run;
      } else {
        buf += text.slice(i, i + run);
        i += run;
      }
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

/** Text for places that hold no picture (headings, table cells): a picture leaves its description. */
const words = (text: string) => readInline(text.trim()).flatMap((n) => (n.type !== 'image' ? [n] : n.attrs.alt ? [{ type: 'text' as const, text: n.attrs.alt }] : []));

/** A paragraph, cut where a picture stands in it. */
function paragraphs(text: string): Block[] {
  const blocks: Block[] = [];
  let line: Inline[] = [];
  const end = () => {
    if (line.some((n) => 'text' in n && n.text.trim())) blocks.push({ type: 'paragraph', content: line });
    line = [];
  };
  for (const node of readInline(text.trim())) {
    if (node.type === 'image') {
      end();
      blocks.push({ type: 'image', attrs: node.attrs });
    } else line.push(node);
  }
  end();
  return blocks;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*))?$/;
const RULE = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+(\S.*)?)?$/;
const HTML = /^\s{0,3}<\/?(?:address|article|aside|blockquote|center|details|div|dl|figure|h[1-6]|iframe|img|ol|p|picture|pre|section|script|style|table|ul|video|audio)(?=[\s>/]|$)/i;
const TABLE_RULE = /^[\s:|-]+$/;
const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || HTML.test(line);
const indentOf = (line: string) => /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;

/** One list from line `i`. Anything an item cannot hold (code, a picture, a table) goes between two parts of the list. */
function readList(lines: string[], i: number, depth: number): { blocks: Block[]; next: number } {
  const [, lead, marker] = ITEM.exec(lines[i]!)!;
  const base = indentOf(lead!);
  const ordered = /\d/.test(marker!);
  const blocks: Block[] = [];
  let items: Block[] = [];
  let number = ordered ? Number.parseInt(marker!, 10) : 1;
  let start = number;
  const endPart = () => {
    if (items.length) blocks.push({ type: ordered ? 'orderedList' : 'bulletList', ...(start === 1 ? {} : { attrs: { start } }), content: items });
    items = [];
    start = ordered ? number : 1;
  };
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]!);
    if (!m || indentOf(m[1]!) > base + 1 || /\d/.test(m[2]!) !== ordered || RULE.test(lines[i]!)) break;
    let first = (m[3] ?? '').replace(/^\[([ xX])\]\s+/, (_w, c: string) => (c === ' ' ? '☐ ' : '☑ '));
    const inner: string[] = [];
    for (i++; i < lines.length; i++) {
      const line = lines[i]!;
      if (!line.trim()) {
        let after = i + 1;
        while (after < lines.length && !lines[after]!.trim()) after++;
        if (after >= lines.length || (indentOf(lines[after]!) <= base + 1 && !ITEM.test(lines[after]!))) break;
        i = after - 1;
        if (indentOf(lines[after]!) > base + 1) inner.push('');
        continue;
      }
      const deeper = indentOf(line) > base + 1;
      if (!deeper && startsBlock(line)) break;
      if (inner.length === 0 && !startsBlock(line)) first += `\n${line.trimStart()}`;
      else if (deeper) inner.push(line.replace(/\t/g, '    '));
      else break;
    }
    const cut = Math.min(...inner.filter((l) => l.trim()).map(indentOf));
    const inside = [...paragraphs(first), ...readBlocks(inner.map((l) => l.slice(cut)), depth + 1)];
    const held = inside.filter((b) => b.type === 'paragraph' || b.type === 'bulletList' || b.type === 'orderedList');
    items.push({ type: 'listItem', content: held[0]?.type === 'paragraph' ? held : [{ type: 'paragraph', content: [] }, ...held] });
    number++;
    if (held.length < inside.length) {
      endPart();
      blocks.push(...inside.filter((b) => !held.includes(b)));
    }
    while (i < lines.length && !lines[i]!.trim()) i++;
  }
  endPart();
  return { blocks, next: i };
}

const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());

function readBlocks(lines: string[], depth = 0): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    if (depth > MAX_DEPTH) return [...blocks, ...paragraphs(lines.slice(i).map((l) => l.trim()).join('\n'))];
    if (/^\s*<!--/.test(line)) {
      while (i < lines.length && !lines[i]!.includes('-->')) i++;
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence || /^(?: {4}|\t)/.test(line)) {
      const body: string[] = [];
      if (fence) {
        const isEnd = (l: string) => { const t = l.trim(); return t.length >= fence[1]!.length && t === fence[1]![0]!.repeat(t.length); };
        for (i++; i < lines.length && !isEnd(lines[i]!); i++) body.push(lines[i]!);
        i++;
      } else for (; i < lines.length && (/^(?: {4}|\t)/.test(lines[i]!) || !lines[i]!.trim()); i++) body.push(lines[i]!.replace(/^(?: {4}|\t)/, ''));
      const code = fence ? body.join('\n') : body.join('\n').trimEnd();
      blocks.push({ type: 'codeBlock', attrs: { language: fence?.[2] || null }, ...(code ? { content: [{ type: 'text', text: code }] } : {}) });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const text = (heading[2] ?? '').trim();
      const closed = /(?:^|\s)#+$/.exec(text.slice(-100));
      const content = words(closed ? text.slice(0, text.length - closed[0].length) : text);
      if (content.length) blocks.push({ type: 'heading', attrs: { level: heading[1]!.length }, content });
      i++;
      continue;
    }
    if (RULE.test(line)) { blocks.push({ type: 'horizontalRule' }); i++; continue; }
    const rule = lines[i + 1];
    if (line.includes('|') && rule?.includes('-') && TABLE_RULE.test(rule)) {
      const aligns = cells(rule).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
      const head = cells(line);
      const row = (type: string, values: string[]): Block => ({
        type: 'tableRow',
        content: head.map((_, n) => ({ type, attrs: { align: aligns[n] ?? 'left' }, content: [{ type: 'paragraph', content: words(values[n] ?? '') }] })),
      });
      const rows = [row('tableHeader', head)];
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(row('tableCell', cells(lines[i]!)));
      blocks.push({ type: 'table', content: rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && (QUOTE.test(lines[i]!) || !startsBlock(lines[i]!)); i++) body.push(lines[i]!.replace(QUOTE, ''));
      const inside = readBlocks(body, depth + 1).flatMap((b) => (b.type === 'blockquote' ? (b.content as Block[]) : b.type === 'heading' ? [{ type: 'paragraph', content: b.content }] : [b]));
      const held = inside.filter((b) => b.type === 'paragraph' || b.type === 'bulletList' || b.type === 'orderedList');
      if (held.length) blocks.push({ type: 'blockquote', content: held });
      blocks.push(...inside.filter((b) => !held.includes(b)));
      continue;
    }
    if (ITEM.test(line)) {
      const list = readList(lines, i, depth);
      blocks.push(...list.blocks);
      i = list.next;
      continue;
    }
    if (HTML.test(line)) {
      const from = i;
      while (i < lines.length && lines[i]!.trim()) i++;
      blocks.push(...htmlToBlocks(lines.slice(from, i).join('\n')));
      continue;
    }
    const body = [line.trimStart()];
    let level = 0;
    for (i++; i < lines.length && lines[i]!.trim(); i++) {
      level = /^\s{0,3}=+\s*$/.test(lines[i]!) ? 1 : /^\s{0,3}-{2,}\s*$/.test(lines[i]!) ? 2 : 0;
      if (level) { i++; break; }
      const item = ITEM.exec(lines[i]!);
      if (item ? item[3] && !/^\d/.test(item[2]!.replace(/^1[.)]$/, '-')) : startsBlock(lines[i]!)) break;
      body.push(lines[i]!.trimStart());
    }
    if (level) blocks.push({ type: 'heading', attrs: { level }, content: words(body.join('\n')) });
    else blocks.push(...paragraphs(body.join('\n')));
  }
  return blocks;
}

export function markdownToBlocks(markdown: string): Block[] {
  return readBlocks(markdown.replace(/\r\n?/g, '\n').split('\n'));
}
