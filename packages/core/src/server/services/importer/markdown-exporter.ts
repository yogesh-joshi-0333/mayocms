/**
 * @module services/importer/markdown-exporter.ts
 * @description Markdown export of editor blocks (task 67 leftover): the same blocks the
 * HTML renderer shows, written as plain Markdown with frontmatter the Markdown importer
 * reads back. Only safe addresses become links or pictures; plugin HTML is reduced to
 * its words, never carried across as markup.
 */
import { asc, gt } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { extractPlainText, sanitizeHref, type TipTapNode } from '../content/tiptap-html.js';

const MAX_DEPTH = 100;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Escapes the characters Markdown would read as formatting inside a line of text. */
export function escapeMarkdownText(text: string): string {
  return text.replace(/([\\`*_[\]<>])/g, '\\$1');
}

/** A link/picture address, or null when it is not safe to write into the file. */
function safeAddress(raw: unknown): string | null {
  const url = sanitizeHref(str(raw));
  if (url === '#') return null;
  // Spaces and brackets would end the (address) part early.
  return url.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function inline(nodes: TipTapNode[] | undefined, depth: number): string {
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return '';
  return nodes
    .map((node, i) => {
      if (!node || typeof node !== 'object') return '';
      if (node.type === 'hardBreak') return '  \n';
      if (typeof node.text === 'string') {
        let text = node.text;
        const marks = Array.isArray(node.marks) ? node.marks : [];
        const code = marks.some((m) => m.type === 'code');
        if (code) {
          const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
          const fence = '`'.repeat(longest + 1);
          text = `${fence}${text}${fence}`;
        } else {
          text = escapeMarkdownText(text);
          if (marks.some((m) => m.type === 'bold')) text = `**${text}**`;
          if (marks.some((m) => m.type === 'italic')) text = `*${text}*`;
          if (marks.some((m) => m.type === 'strike')) text = `~~${text}~~`;
        }
        const link = marks.find((m) => m.type === 'link');
        if (link) {
          const href = safeAddress(link.attrs?.href);
          if (href) text = `[${text}](${href})`;
        }
        return text;
      }
      // Two paragraphs on one line (a callout) keep a space between them.
      if (Array.isArray(node.content)) return (i > 0 && node.type === 'paragraph' ? ' ' : '') + inline(node.content, depth + 1);
      return '';
    })
    .join('');
}

function listMarkdown(list: TipTapNode, depth: number, indent: string): string {
  const ordered = list.type === 'orderedList';
  const start = Number.isInteger(Number(list.attrs?.start)) && Number(list.attrs?.start) > 0 ? Number(list.attrs?.start) : 1;
  const items = (Array.isArray(list.content) ? list.content : []).filter((i) => i?.type === 'listItem');
  return items
    .map((item, index) => {
      const marker = ordered ? `${start + index}.` : '-';
      const parts: string[] = [];
      for (const child of Array.isArray(item.content) ? item.content : []) {
        if (child.type === 'bulletList' || child.type === 'orderedList') {
          parts.push(listMarkdown(child, depth + 1, `${indent}  `));
        } else if (child.type === 'paragraph') {
          parts.push(inline(child.content, depth + 1));
        } else {
          const rendered = blockMarkdown(child, depth + 1);
          if (rendered) parts.push(rendered);
        }
      }
      const [first = '', ...rest] = parts;
      const tail = rest.length ? `\n${rest.join('\n')}` : '';
      return `${indent}${marker} ${first}${tail}`;
    })
    .join('\n');
}

function tableMarkdown(table: TipTapNode, depth: number): string {
  const rows = (Array.isArray(table.content) ? table.content : []).filter((r) => r?.type === 'tableRow');
  const cellsOf = (row: TipTapNode) =>
    (Array.isArray(row.content) ? row.content : []).filter((c) => c?.type === 'tableCell' || c?.type === 'tableHeader');
  const cellText = (cell: TipTapNode) => {
    const content = Array.isArray(cell.content) ? cell.content : [];
    const text =
      content.length === 1 && content[0]?.type === 'paragraph'
        ? inline(content[0].content, depth + 1)
        : content.map((c) => blockMarkdown(c, depth + 1)).filter(Boolean).join(' ');
    return text.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
  };
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => cellsOf(r).length), 0);
  if (width === 0) return '';
  const first = rows[0]!;
  const hasHead = cellsOf(first).length > 0 && cellsOf(first).every((c) => c.type === 'tableHeader');
  const head = hasHead ? cellsOf(first).map(cellText) : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  while (head.length < width) head.push('');
  const body = (hasHead ? rows.slice(1) : rows).map((row) => {
    const cells = cellsOf(row).map(cellText);
    while (cells.length < width) cells.push('');
    return `| ${cells.join(' | ')} |`;
  });
  return [`| ${head.join(' | ')} |`, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body].join('\n');
}

function pictureMarkdown(src: unknown, alt: unknown, decorative: unknown): string {
  const address = safeAddress(src);
  if (!address) return '';
  const words = decorative === true ? '' : escapeMarkdownText(str(alt));
  return `![${words}](${address})`;
}

/** Plugin HTML as words only: script/style bodies dropped, tags removed, entities kept simple. */
function htmlWords(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function blockMarkdown(block: TipTapNode, depth: number): string {
  if (!block || typeof block !== 'object' || depth > MAX_DEPTH) return '';
  const attrs = block.attrs ?? {};
  switch (block.type) {
    case 'heading': {
      const level = Math.min(Math.max(Number(attrs.level ?? 2) || 2, 1), 6);
      const text = inline(block.content, depth + 1).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph': {
      const text = inline(block.content, depth + 1).trim();
      // A paragraph that starts like a heading, quote or list item stays a paragraph.
      return text.replace(/^([#>\-+])/, '\\$1').replace(/^(\d+)([.)])(\s)/, '$1\\$2$3');
    }
    case 'blockquote': {
      const inner = (Array.isArray(block.content) ? block.content : [])
        .map((c) => (c.type === 'paragraph' ? inline(c.content, depth + 1) : blockMarkdown(c, depth + 1)))
        .filter(Boolean)
        .join('\n\n');
      return inner
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    }
    case 'bulletList':
    case 'orderedList':
      return listMarkdown(block, depth + 1, '');
    case 'table':
      return tableMarkdown(block, depth + 1);
    case 'codeBlock': {
      const code = extractPlainText(block);
      const language = str(attrs.language).replace(/[^a-zA-Z0-9+#-]/g, '').slice(0, 30);
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((r) => r.length));
      const fence = '`'.repeat(longest + 1);
      return `${fence}${language}\n${code}\n${fence}`;
    }
    case 'horizontalRule':
      return '---';
    case 'image':
      return pictureMarkdown(attrs.src, attrs.alt, attrs.decorative);
    case 'gallery': {
      const images = Array.isArray(attrs.images) ? (attrs.images as Array<Record<string, unknown>>) : [];
      return images.map((img) => pictureMarkdown(img?.url, img?.alt, img?.decorative)).filter(Boolean).join('\n\n');
    }
    case 'button': {
      const href = safeAddress(attrs.url);
      const label = escapeMarkdownText(str(attrs.label) || 'Learn More');
      return href ? `[${label}](${href})` : label;
    }
    case 'hero': {
      const parts: string[] = [];
      if (str(attrs.title)) parts.push(`## ${escapeMarkdownText(str(attrs.title))}`);
      if (str(attrs.subtitle)) parts.push(escapeMarkdownText(str(attrs.subtitle)));
      const href = safeAddress(attrs.ctaUrl);
      if (str(attrs.ctaLabel)) parts.push(href ? `[${escapeMarkdownText(str(attrs.ctaLabel))}](${href})` : escapeMarkdownText(str(attrs.ctaLabel)));
      return parts.join('\n\n');
    }
    case 'details':
      return [`**${escapeMarkdownText(String(attrs.summary ?? '') || 'Show more')}**`, ...(Array.isArray(block.content) ? block.content : []).map((child) => blockMarkdown(child, depth + 1))].filter(Boolean).join('\n\n');
    case 'callout': {
      const variant = attrs.variant === 'warning' ? 'Warning' : attrs.variant === 'success' ? 'Success' : 'Note';
      const text = inline(block.content, depth + 1).trim() || escapeMarkdownText(extractPlainText(block).trim());
      return text ? `> **${variant}:** ${text}` : '';
    }
    case 'columns': {
      const items = Array.isArray(attrs.items) ? attrs.items : [];
      return items.map((item) => escapeMarkdownText(String(item))).filter(Boolean).join('\n\n');
    }
    case 'embed': {
      const href = safeAddress(attrs.url);
      if (!href) return '';
      const label = escapeMarkdownText(str(attrs.title) || href);
      return `[${label}](${href})`;
    }
    case 'rawHtml': {
      const words = htmlWords(str(attrs.html));
      return words ? escapeMarkdownText(words) : '';
    }
    default: {
      // Design, form and unknown blocks: keep their words, drop the machinery.
      const words = extractPlainText(block).trim();
      return words ? escapeMarkdownText(words) : '';
    }
  }
}

/** Renders a post's TipTap blocks (JSON string or parsed array) as Markdown. Never throws. */
export function blocksToMarkdown(contentBlocks: string | TipTapNode[]): string {
  try {
    const blocks = (typeof contentBlocks === 'string' ? JSON.parse(contentBlocks) : contentBlocks) as TipTapNode[];
    if (!Array.isArray(blocks)) return '';
    return blocks.map((b) => blockMarkdown(b, 0)).filter(Boolean).join('\n\n');
  } catch {
    return '';
  }
}

export interface MarkdownPost {
  title: string;
  slug: string;
  postTypeSlug: string;
  status: string;
  excerpt?: string | null;
  publishedAt?: string | null;
  contentBlocks: string;
}

/** One post as a Markdown file: frontmatter the importer reads, then the body. */
export function postToMarkdown(post: MarkdownPost): string {
  const quoted = (v: string) => JSON.stringify(v);
  const lines = [
    '---',
    `title: ${quoted(post.title)}`,
    `slug: ${quoted(post.slug)}`,
    `type: ${quoted(post.postTypeSlug)}`,
    `status: ${quoted(post.status)}`,
  ];
  if (post.publishedAt) lines.push(`date: ${quoted(post.publishedAt)}`);
  if (post.excerpt) lines.push(`excerpt: ${quoted(post.excerpt)}`);
  lines.push('---', '');
  const body = blocksToMarkdown(post.contentBlocks);
  return `${lines.join('\n')}${body ? `${body}\n` : ''}`;
}

/**
 * Every post as Markdown, one frontmatter document after another, read a page at a
 * time like the JSON export. Password hashes and settings never leave in this file;
 * it is a reading/moving copy, not a backup.
 */
export async function* exportMarkdownChunks(db: MayoDB, options: { pageSize?: number } = {}): AsyncGenerator<string> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? 200));
  const { posts } = schemaFor(db);
  yield '<!-- Mayo Markdown export: one document per post, each with its own frontmatter. -->\n\n';
  let lastId: string | null = null;
  for (;;) {
    const page: Array<typeof posts.$inferSelect> = await execAll(
      db
        .select()
        .from(posts)
        .where(lastId === null ? undefined : gt(posts.id, lastId))
        .orderBy(asc(posts.id))
        .limit(pageSize)
    );
    if (page.length === 0) break;
    lastId = page[page.length - 1]!.id;
    for (const row of page) {
      yield `${postToMarkdown(row)}\n`;
    }
  }
}
