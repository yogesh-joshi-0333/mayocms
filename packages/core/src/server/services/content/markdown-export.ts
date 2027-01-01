/**
 * @module services/content/markdown-export.ts
 * @description Markdown version of a public post or page (`/post/<slug>.md`, `/<page>.md`,
 * `/<type>/<slug>.md`, tasks 117/128): the same words a visitor reads, as plain Markdown
 * with a small front-matter header (title, canonical address, dates, author) — for feed
 * readers, note apps, AI tools and anyone saving a copy. Only public, published,
 * already-live content answers; drafts, members-only, password and future-dated posts
 * answer exactly like a missing address, so the `.md` form never confirms a locked slug.
 * Forms, embeds and plugin/design blocks cannot work as Markdown and are left out
 * (an embed becomes a plain link to its address when it has a safe one).
 */

import { and, eq, ne } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { extractPlainText, sanitizeHref, type TipTapNode } from './tiptap-html.js';

const MAX_DEPTH = 100;

/** Which post a `.md` address names, or null when the shape is not a Markdown address. */
export function markdownPath(path: string): { typeSlug: string; slug: string } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  const match = /^\/(?:([^/]+)\/)?([^/]+)\.md$/.exec(decoded);
  if (!match) return null;
  const slug = match[2]!;
  if (!slug || slug.startsWith('.')) return null;
  return { typeSlug: match[1] ?? 'page', slug };
}

/** Escape Markdown punctuation in plain text (never touches letters, any script). */
const escapeMd = (text: string): string => text.replace(/([\\`*_[\]<>])/g, '\\$1');

/** A line that would read as a heading/list/quote/rule gets its first mark escaped. */
const escapeLineStart = (text: string): string =>
  text.replace(/^(\s*)(#{1,6}\s|>|[-+*]\s|\d+[.)]\s|---+\s*$|===+\s*$)/, '$1\\$2');

function absolute(href: string, siteUrl: string): string | null {
  const safe = sanitizeHref(href);
  if (safe === '#') return null;
  if (safe.startsWith('/')) return `${siteUrl.replace(/\/+$/, '')}${safe}`;
  return safe;
}

/** Link destination: angle-bracket form when it carries spaces or parentheses. */
const destination = (url: string): string => (/[\s()]/.test(url) ? `<${url.replace(/>/g, '%3E')}>` : url);

function inline(nodes: TipTapNode[] | undefined, siteUrl: string, depth: number, notes: string[] = []): string {
  if (!Array.isArray(nodes) || depth > MAX_DEPTH) return '';
  return nodes
    .map((node, i) => {
      if (node.type === 'hardBreak') return '  \n';
      if (node.type === 'footnote') {
        const note = typeof node.attrs?.note === 'string' ? node.attrs.note.trim().slice(0, 2000) : '';
        if (!note) return '';
        notes.push(note.replace(/\s*\n\s*/g, ' '));
        return `[^${notes.length}]`;
      }
      if (typeof node.text === 'string') {
        let text = escapeMd(node.text);
        const marks = Array.isArray(node.marks) ? node.marks : [];
        // Code first: no other mark is read inside a code span.
        if (marks.some((m) => m.type === 'code')) {
          const ticks = '`'.repeat(Math.max(1, ...[...node.text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
          return `${ticks}${node.text}${ticks}`;
        }
        if (marks.some((m) => m.type === 'bold')) text = `**${text}**`;
        if (marks.some((m) => m.type === 'italic')) text = `*${text}*`;
        if (marks.some((m) => m.type === 'strike')) text = `~~${text}~~`;
        const link = marks.find((m) => m.type === 'link');
        if (link) {
          const url = absolute(String(link.attrs?.href ?? ''), siteUrl);
          if (url) text = `[${text}](${destination(url)})`;
        }
        return text;
      }
      // Two paragraphs on one line (a table cell) keep a space between them.
      if (Array.isArray(node.content)) return (i > 0 && node.type === 'paragraph' ? ' ' : '') + inline(node.content, siteUrl, depth + 1, notes);
      return '';
    })
    .join('');
}

function listItems(list: TipTapNode, siteUrl: string, depth: number, ordered: boolean, notes: string[] = []): string {
  const items = Array.isArray(list.content) ? list.content : [];
  const start = Number(list.attrs?.start ?? 1) || 1;
  return items
    .map((item, index) => {
      const marker = ordered ? `${start + index}. ` : '- ';
      const parts: string[] = [];
      for (const child of Array.isArray(item.content) ? item.content : []) {
        if (child.type === 'bulletList' || child.type === 'orderedList') {
          parts.push(
            listItems(child, siteUrl, depth + 1, child.type === 'orderedList', notes)
              .split('\n')
              .map((line) => `  ${line}`)
              .join('\n')
          );
        } else if (child.type === 'paragraph') {
          parts.push(escapeLineStart(inline(child.content, siteUrl, depth + 1, notes)));
        } else {
          const rendered = block(child, siteUrl, depth + 1, notes);
          if (rendered) parts.push(rendered);
        }
      }
      const [first = '', ...rest] = parts.join('\n').split('\n');
      return [`${marker}${first}`, ...rest.map((line) => (line ? `  ${line}` : line))].join('\n');
    })
    .join('\n');
}

function tableMd(table: TipTapNode, siteUrl: string, depth: number, notes: string[] = []): string {
  const rows = (Array.isArray(table.content) ? table.content : []).filter((r) => r.type === 'tableRow');
  const cellsOf = (row: TipTapNode) =>
    (Array.isArray(row.content) ? row.content : [])
      .filter((c) => c.type === 'tableCell' || c.type === 'tableHeader')
      .map((cell) => inline(cell.content, siteUrl, depth + 1, notes).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim());
  if (rows.length === 0) return '';
  const grid = rows.map(cellsOf);
  const width = Math.max(...grid.map((r) => r.length), 1);
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const [head, ...body] = grid;
  return [line(head!), `| ${Array.from({ length: width }, () => '---').join(' | ')} |`, ...body.map(line)].join('\n');
}

function block(node: TipTapNode, siteUrl: string, depth: number, notes: string[] = []): string {
  if (!node || depth > MAX_DEPTH) return '';
  const attrs = node.attrs ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (node.type) {
    case 'heading': {
      const level = Math.min(Math.max(Number(attrs.level ?? 2) || 2, 1), 6);
      const text = inline(node.content, siteUrl, depth + 1, notes).trim();
      return text ? `${'#'.repeat(level)} ${text}` : '';
    }
    case 'paragraph': {
      const text = inline(node.content, siteUrl, depth + 1, notes).trim();
      return text ? escapeLineStart(text) : '';
    }
    case 'blockquote':
    case 'callout': {
      const inner = (Array.isArray(node.content) ? node.content : [])
        .map((child) => block(child, siteUrl, depth + 1, notes))
        .filter(Boolean)
        .join('\n\n');
      const text = inner || inline(node.content, siteUrl, depth + 1, notes).trim();
      return text
        ? text
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n')
        : '';
    }
    case 'bulletList':
      return listItems(node, siteUrl, depth + 1, false, notes);
    case 'orderedList':
      return listItems(node, siteUrl, depth + 1, true, notes);
    case 'codeBlock': {
      const code = extractPlainText(node).replace(/\n$/, '');
      const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      const lang = /^[a-z0-9+#-]{1,20}$/i.test(str(attrs.language)) ? str(attrs.language) : '';
      return `${fence}${lang}\n${code}\n${fence}`;
    }
    case 'horizontalRule':
      return '---';
    case 'details':
      return [`**${escapeMd(str(attrs.summary) || 'Show more')}**`, ...(Array.isArray(node.content) ? node.content : []).map((child) => block(child, siteUrl, depth + 1, notes))].filter(Boolean).join('\n\n');
    case 'table':
      return tableMd(node, siteUrl, depth + 1, notes);
    case 'image': {
      const url = absolute(str(attrs.src), siteUrl);
      if (!url) return '';
      const alt = attrs.decorative === true ? '' : str(attrs.alt);
      return `![${escapeMd(alt)}](${destination(url)})`;
    }
    case 'gallery': {
      const images = Array.isArray(attrs.images) ? (attrs.images as Array<Record<string, unknown>>) : [];
      return images
        .map((img) => {
          const url = absolute(str(img?.url), siteUrl);
          return url ? `![${escapeMd(img.decorative === true ? '' : str(img.alt))}](${destination(url)})` : '';
        })
        .filter(Boolean)
        .join('\n\n');
    }
    case 'button': {
      const url = absolute(str(attrs.url), siteUrl);
      const label = escapeMd(str(attrs.label) || 'Learn More');
      return url ? `[${label}](${destination(url)})` : label;
    }
    case 'hero': {
      const parts: string[] = [];
      if (str(attrs.title)) parts.push(`## ${escapeMd(str(attrs.title))}`);
      if (str(attrs.subtitle)) parts.push(escapeMd(str(attrs.subtitle)));
      const url = absolute(str(attrs.ctaUrl), siteUrl);
      if (str(attrs.ctaLabel)) parts.push(url ? `[${escapeMd(str(attrs.ctaLabel))}](${destination(url)})` : escapeMd(str(attrs.ctaLabel)));
      return parts.join('\n\n');
    }
    case 'columns': {
      const items = Array.isArray(attrs.items) ? attrs.items : [];
      return items.map((t) => escapeMd(String(t))).filter(Boolean).join('\n\n');
    }
    case 'video':
    case 'audio': {
      const url = absolute(str(attrs.src), siteUrl);
      if (!url) return '';
      const label = escapeMd(str(attrs.title).trim() || `Open the ${node.type} file`);
      return `[${label}](${destination(url)})`;
    }
    case 'beforeAfter': {
      const alt = str(attrs.alt).trim();
      const side = (rawUrl: unknown, rawLabel: unknown, fallback: string) => {
        const url = absolute(str(rawUrl), siteUrl);
        if (!url) return '';
        const name = str(rawLabel).trim() || fallback;
        return `![${escapeMd(alt ? `${alt} (${name.toLowerCase()})` : name)}](${destination(url)})`;
      };
      return [side(attrs.beforeUrl, attrs.beforeLabel, 'Before'), side(attrs.afterUrl, attrs.afterLabel, 'After')]
        .filter(Boolean)
        .join('\n\n');
    }
    case 'embed': {
      const url = absolute(str(attrs.url) || str(attrs.src), siteUrl);
      return url ? `[${escapeMd(str(attrs.title) || url)}](${destination(url)})` : '';
    }
    case 'doc':
      return (Array.isArray(node.content) ? node.content : [])
        .map((child) => block(child, siteUrl, depth + 1, notes))
        .filter(Boolean)
        .join('\n\n');
    default:
      // Forms, design and plugin blocks have no Markdown form; unknown text blocks keep their words.
      if (node.type === 'pluginForm' || node.type === 'design' || node.type === 'rawHtml' || node.type === 'serverHtml') return '';
      return Array.isArray(node.content) ? inline(node.content, siteUrl, depth + 1, notes).trim() : '';
  }
}

/** Editor blocks as Markdown (pure). Same-site addresses become absolute. */
export function blocksToMarkdown(blocks: string | TipTapNode[], siteUrl: string): string {
  try {
    const parsed = (typeof blocks === 'string' ? JSON.parse(blocks) : blocks) as TipTapNode[];
    if (!Array.isArray(parsed)) return '';
    const notes: string[] = [];
    const body = parsed
      .map((node) => block(node, siteUrl, 0, notes))
      .filter(Boolean)
      .join('\n\n');
    if (notes.length === 0) return body;
    const definitions = notes.map((note, i) => `[^${i + 1}]: ${escapeMd(note)}`).join('\n');
    return body ? `${body}\n\n${definitions}` : definitions;
  } catch {
    return '';
  }
}

/** The HTML address a `.md` document is the Markdown version of. */
export function markdownCanonicalPath(typeSlug: string, slug: string): string {
  return typeSlug === 'post'
    ? `/post/${encodeURIComponent(slug)}`
    : typeSlug === 'page'
      ? `/${encodeURIComponent(slug)}`
      : `/${encodeURIComponent(typeSlug)}/${encodeURIComponent(slug)}`;
}

const yamlString = (value: string): string => JSON.stringify(value);

/**
 * The Markdown document for one `.md` address, or null when no public live post/page
 * answers there. `canonicalPath` is the HTML address, for the `Link: rel="canonical"` header.
 */
export async function markdownDocument(
  siteUrl: string,
  typeSlug: string,
  slug: string
): Promise<{ body: string; canonicalPath: string } | null> {
  const { db } = getDatabase();
  const { posts, users, terms, postTerms } = schemaFor(db);
  const base = siteUrl.replace(/\/+$/, '');
  const row = await execGet(
    db
      .select({
        id: posts.id,
        title: posts.title,
        excerpt: posts.excerpt,
        contentBlocks: posts.contentBlocks,
        publishedAt: posts.publishedAt,
        updatedAt: posts.updatedAt,
        authorName: users.displayName,
        authorUsername: users.username,
      })
      .from(posts)
      .innerJoin(users, eq(posts.authorId, users.id))
      .where(
        and(
          eq(posts.postTypeSlug, typeSlug),
          eq(posts.slug, slug),
          eq(posts.status, 'published'),
          ne(posts.visibility, 'members'),
          ne(posts.visibility, 'password')
        )
      )
  );
  if (!row) return null;
  // Future-dated: not live yet, exactly like a missing address.
  if (row.publishedAt && Date.parse(row.publishedAt.replace(' ', 'T')) > Date.now()) return null;

  const canonicalPath = markdownCanonicalPath(typeSlug, slug);
  const termRows = await execAll(
    db
      .select({ taxonomy: terms.taxonomySlug, name: terms.name })
      .from(terms)
      .innerJoin(postTerms, eq(postTerms.termId, terms.id))
      .where(eq(postTerms.postId, row.id))
  );
  const categories = termRows.filter((t) => t.taxonomy === 'category').map((t) => t.name);
  const tags = termRows.filter((t) => t.taxonomy === 'post_tag').map((t) => t.name);

  const front = [
    '---',
    `title: ${yamlString(row.title)}`,
    `canonical: ${yamlString(`${base}${canonicalPath}`)}`,
    ...(row.publishedAt ? [`published: ${yamlString(row.publishedAt)}`] : []),
    ...(row.updatedAt ? [`updated: ${yamlString(row.updatedAt)}`] : []),
    `author: ${yamlString(row.authorName || row.authorUsername)}`,
    ...(categories.length ? [`categories: [${categories.map(yamlString).join(', ')}]`] : []),
    ...(tags.length ? [`tags: [${tags.map(yamlString).join(', ')}]`] : []),
    '---',
    '',
    `# ${escapeMd(row.title)}`,
  ];
  const excerpt = row.excerpt?.trim() ? `\n\n> ${escapeMd(row.excerpt.trim())}` : '';
  const body = blocksToMarkdown(row.contentBlocks, base);
  return { body: `${front.join('\n')}${excerpt}${body ? `\n\n${body}` : ''}\n`, canonicalPath };
}
