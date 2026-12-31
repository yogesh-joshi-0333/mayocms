/**
 * @module services/importer/generic-import.ts
 * @description Generic import (tasks 76/77): CSV, JSON array, Markdown, RSS/Atom
 * and Ghost exports into posts/pages, and CSV rows into a model. Every format
 * first becomes plain {@link GenericPost} rows, so the write path is one place:
 * dry-run (`preview`) writes nothing, and a post whose type+slug already exists
 * is skipped, which makes a re-run after an interruption resume instead of
 * duplicating. HTML bodies go through the same parser as the WordPress import,
 * so scripts and unsafe links never reach the stored blocks.
 */

import { createHash, randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { schemaFor, type DatabaseConnection, type MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { validateContentBlocks } from '../content/block-validator.js';
import { syncPostToFts } from '../content/search-service.js';
import { sanitizeHref } from '../content/tiptap-html.js';
import { slugifyImportedSlug, slugifyText } from '../slugify.js';
import { createRecord, getModel, recordSchema, type ModelActor } from '../schema/model-service.js';
import { parseGutenbergToTipTap } from './gutenberg-parser.js';

export type GenericImportFormat = 'csv' | 'json' | 'markdown' | 'rss' | 'ghost' | 'html';
export type GenericStatus = 'draft' | 'pending' | 'published' | 'private' | 'scheduled' | 'archived';
export type GenericVisibility = 'public' | 'members';

export interface GenericPost {
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: Array<Record<string, unknown>>;
  status: GenericStatus;
  visibility: GenericVisibility;
  publishedAt: string | null;
  tags: string[];
  categories: string[];
  postTypeSlug: string;
}

export interface GenericImportReport {
  imported: number;
  skippedDuplicates: number;
  importedTerms: number;
  preview: boolean;
  errors: Array<{ item: string; error: string }>;
}

/** One file may carry at most this many posts/records (the 25 MB upload cap bounds the rest). */
export const GENERIC_IMPORT_MAX_ROWS = 1000;

const STATUS_MAP: Record<string, GenericStatus> = {
  publish: 'published', published: 'published', live: 'published',
  draft: 'draft', pending: 'pending', private: 'private',
  future: 'scheduled', scheduled: 'scheduled', archived: 'archived', archive: 'archived',
};

function toStatus(raw: unknown, fallback: GenericStatus = 'draft'): GenericStatus {
  if (raw === true) return 'draft';
  return STATUS_MAP[String(raw ?? '').trim().toLowerCase()] ?? fallback;
}

function toIso(raw: unknown): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function splitList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean).slice(0, 50);
  return String(raw ?? '').split(/[;,|]/).map((v) => v.trim()).filter(Boolean).slice(0, 50);
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A body that is HTML becomes blocks through the WordPress-import parser; plain text becomes paragraphs. */
function bodyToBlocks(body: string): Array<Record<string, unknown>> {
  const text = body.trim();
  if (!text) return [];
  if (/<[a-z][^>]*>/i.test(text)) {
    // The block parser keeps unknown tags as text; script/style/frame bodies must not survive even as text.
    const clean = text.replace(/<(script|style|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
    return parseGutenbergToTipTap(clean) as unknown as Array<Record<string, unknown>>;
  }
  return text.split(/\n{2,}/).map((p) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: p.replace(/\s*\n\s*/g, ' ').trim() }],
  })).filter((b) => (b.content[0] as { text: string }).text);
}

function makePost(input: Partial<GenericPost> & { title: string }): GenericPost {
  const title = input.title.trim().slice(0, 1000);
  return {
    title,
    slug: slugifyImportedSlug(input.slug, title) || `imported-${randomUUID().slice(0, 8)}`,
    excerpt: input.excerpt?.trim() ? input.excerpt.trim().slice(0, 5000) : null,
    contentBlocks: input.contentBlocks ?? [],
    // Scheduled without a date would go live at once, so it waits as a draft.
    status: input.status === 'scheduled' && !input.publishedAt ? 'draft' : input.status ?? 'draft',
    visibility: input.visibility ?? 'public',
    publishedAt: input.publishedAt ?? null,
    tags: input.tags ?? [],
    categories: input.categories ?? [],
    postTypeSlug: input.postTypeSlug || 'post',
  };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** RFC 4180 CSV with a header row. Comma or semicolon (detected from the header), BOM and CRLF handled. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (quoted) throw new Error('The CSV file has a quote that is never closed. Fix it and retry.');
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  const [header, ...data] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!header) return [];
  const names = header.map((h) => h.trim());
  return data.map((cells) => Object.fromEntries(names.map((name, i) => [name, cells[i] ?? ''])));
}

// ---------------------------------------------------------------------------
// Rows (CSV / JSON array) -> posts
// ---------------------------------------------------------------------------

const pick = (row: Record<string, unknown>, names: string[]): unknown => {
  const byLower = new Map(Object.entries(row).map(([k, v]) => [k.trim().toLowerCase(), v]));
  for (const name of names) {
    const value = byLower.get(name);
    if (value !== undefined && String(value).trim() !== '') return value;
  }
  return undefined;
};

export function rowsToPosts(rows: Array<Record<string, unknown>>): { posts: GenericPost[]; errors: GenericImportReport['errors'] } {
  const posts: GenericPost[] = [];
  const errors: GenericImportReport['errors'] = [];
  rows.slice(0, GENERIC_IMPORT_MAX_ROWS).forEach((row, i) => {
    const title = String(pick(row, ['title', 'name', 'headline']) ?? '').trim();
    if (!title) {
      errors.push({ item: `Row ${i + 2}`, error: 'No title. Every row needs a title column.' });
      return;
    }
    const draft = pick(row, ['draft']);
    const status = draft !== undefined && ['true', '1', 'yes'].includes(String(draft).trim().toLowerCase())
      ? 'draft' as const
      : toStatus(pick(row, ['status', 'state']));
    posts.push(makePost({
      title,
      slug: String(pick(row, ['slug', 'url', 'permalink']) ?? ''),
      excerpt: String(pick(row, ['excerpt', 'summary', 'description']) ?? '') || null,
      contentBlocks: bodyToBlocks(String(pick(row, ['content', 'body', 'html', 'text']) ?? '')),
      status,
      publishedAt: toIso(pick(row, ['publishedat', 'published_at', 'date', 'published'])),
      tags: splitList(pick(row, ['tags', 'tag'])),
      categories: splitList(pick(row, ['categories', 'category'])),
      postTypeSlug: String(pick(row, ['type', 'posttype', 'post_type']) ?? 'post').trim() || 'post',
    }));
  });
  if (rows.length > GENERIC_IMPORT_MAX_ROWS) {
    errors.push({ item: 'File', error: `Only the first ${GENERIC_IMPORT_MAX_ROWS} rows were read. Split the file and import the rest.` });
  }
  return { posts, errors };
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

type InlineNode = { type: 'text'; text: string; marks?: Array<{ type: string; attrs?: Record<string, string> }> };

/** Inline Markdown: `code`, **bold**, *italic*, [text](url). Unsafe link targets become plain text. */
function inlineMarkdown(text: string): InlineNode[] {
  const out: InlineNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*]+\*)|(\[[^\]]*\]\([^)\s]+\))/g;
  let last = 0;
  const plain = (s: string) => { if (s) out.push({ type: 'text', text: s }); };
  for (let m = re.exec(text); m; m = re.exec(text)) {
    plain(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('`')) out.push({ type: 'text', text: token.slice(1, -1), marks: [{ type: 'code' }] });
    else if (token.startsWith('**')) out.push({ type: 'text', text: token.slice(2, -2), marks: [{ type: 'bold' }] });
    else if (token.startsWith('~~')) out.push({ type: 'text', text: token.slice(2, -2), marks: [{ type: 'strike' }] });
    else if (token.startsWith('*')) out.push({ type: 'text', text: token.slice(1, -1), marks: [{ type: 'italic' }] });
    else {
      const link = /^\[([^\]]*)\]\(([^)\s]+)\)$/.exec(token)!;
      const href = sanitizeHref(link[2]!);
      if (href === '#') plain(link[1]!);
      else out.push({ type: 'text', text: link[1]!, marks: [{ type: 'link', attrs: { href } }] });
    }
    last = m.index + token.length;
  }
  plain(text.slice(last));
  return out.filter((n) => n.text !== '');
}

const para = (text: string) => ({ type: 'paragraph', content: inlineMarkdown(text) });

export function markdownToBlocks(markdown: string): Array<Record<string, unknown>> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Array<Record<string, unknown>> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const fence = /^```(\w*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      blocks.push({ type: 'codeBlock', attrs: { language: fence[1] || null }, content: [{ type: 'text', text: body.join('\n') }] });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', attrs: { level: Math.min(heading[1]!.length, 6) }, content: inlineMarkdown(heading[2]!.trim()) });
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { blocks.push({ type: 'horizontalRule' }); i++; continue; }
    const image = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line.trim());
    if (image) {
      const src = sanitizeHref(image[2]!);
      if (src !== '#') blocks.push({ type: 'image', attrs: { src, alt: image[1]! } });
      i++;
      continue;
    }
    const tableHead = line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]!) && lines[i + 1]!.includes('-');
    if (tableHead) {
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const aligns = cells(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
      const head = cells(line);
      const rows: Array<Record<string, unknown>> = [{
        type: 'tableRow',
        content: head.map((c, n) => ({ type: 'tableHeader', attrs: { align: aligns[n] ?? 'left' }, content: [para(c)] })),
      }];
      i += 2;
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        const row = cells(lines[i++]!);
        rows.push({
          type: 'tableRow',
          content: head.map((_, n) => ({ type: 'tableCell', attrs: { align: aligns[n] ?? 'left' }, content: [para(row[n] ?? '')] })),
        });
        if (rows.length > 500) break;
      }
      blocks.push({ type: 'table', content: rows });
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) body.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      blocks.push({ type: 'blockquote', content: [para(body.join(' ').trim())] });
      continue;
    }
    const listItem = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;
    if (listItem.test(line)) {
      const ordered = listItem.exec(line)![1] !== undefined;
      const items: Array<Record<string, unknown>> = [];
      while (i < lines.length) {
        const m = listItem.exec(lines[i]!);
        if (!m || (m[1] !== undefined) !== ordered) break;
        items.push({ type: 'listItem', content: [para(m[2]!.trim().replace(/^\[([ xX])\]\s+/, (_w, c: string) => (c.toLowerCase() === 'x' ? '☑ ' : '☐ ')))] });
        i++;
      }
      blocks.push({ type: ordered ? 'orderedList' : 'bulletList', content: items });
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6})\s|^```|^\s*>/.test(lines[i]!) && !listItem.test(lines[i]!)) {
      body.push(lines[i++]!.trim());
    }
    if (body.length) blocks.push(para(body.join(' ')));
  }
  return blocks;
}

/** One Markdown file: optional `---` frontmatter (title, slug, date, tags, categories, draft/status, excerpt, type). */
export function parseMarkdownPost(text: string, filename?: string): GenericPost {
  let body = text.replace(/^﻿/, '');
  const meta: Record<string, string> = {};
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(body.replace(/\r\n/g, '\n'));
  if (front) {
    body = body.replace(/\r\n/g, '\n').slice(front[0].length);
    for (const line of front[1]!.split('\n')) {
      const m = /^([\w-]+):\s*(.*)$/.exec(line);
      if (m) {
        const raw = m[2]!.trim();
        // A double-quoted value is read with its escapes (the Markdown export writes
        // titles that way), so a quote or colon in a title survives the round trip.
        let value = raw.replace(/^["']|["']$/g, '');
        if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
          try {
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed === 'string') value = parsed;
          } catch {
            // Not a quoted string after all: keep the plain reading above.
          }
        }
        meta[m[1]!.toLowerCase()] = value;
      }
    }
  }
  const blocks = markdownToBlocks(body);
  const firstHeading = blocks.find((b) => b.type === 'heading');
  const headingText = firstHeading
    ? ((firstHeading.content as InlineNode[] | undefined) ?? []).map((n) => n.text).join('')
    : '';
  const title = meta.title || headingText || (filename ? filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : 'Untitled');
  const draft = ['true', '1', 'yes'].includes((meta.draft ?? '').toLowerCase());
  const notDraft = ['false', '0', 'no'].includes((meta.draft ?? '').toLowerCase());
  return makePost({
    title,
    slug: meta.slug || '',
    excerpt: meta.excerpt || meta.description || null,
    contentBlocks: blocks,
    status: draft ? 'draft' : toStatus(meta.status, notDraft ? 'published' : 'draft'),
    publishedAt: toIso(meta.date ?? meta.published_at),
    tags: splitList((meta.tags ?? '').replace(/^\[|\]$/g, '')),
    categories: splitList((meta.categories ?? meta.category ?? '').replace(/^\[|\]$/g, '')),
    postTypeSlug: meta.type || 'post',
  });
}

// ---------------------------------------------------------------------------
// RSS / Atom and Ghost
// ---------------------------------------------------------------------------

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
      if (ent[0] === '#') {
        const code = ent[1] === 'x' || ent[1] === 'X' ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
        return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return XML_ENTITIES[ent.toLowerCase()] ?? whole;
    })
    .trim();
}

function xmlTag(block: string, tag: string): string {
  const m = new RegExp(`<${tag.replace(/:/g, '\\:')}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag.replace(/:/g, '\\:')}>`, 'i').exec(block);
  return m ? decodeXml(m[1]!) : '';
}

function slugFromLink(link: string): string {
  try {
    const parts = new URL(link).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] ?? '';
  } catch {
    return '';
  }
}

/** RSS 2.0 items and Atom entries. Medium and most blogs export one of these. */
export function parseFeed(xml: string): GenericPost[] {
  const posts: GenericPost[] = [];
  for (const item of xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? []) {
    const title = stripTags(xmlTag(item, 'title')) || 'Untitled';
    const link = xmlTag(item, 'link');
    const body = xmlTag(item, 'content:encoded') || xmlTag(item, 'description');
    posts.push(makePost({
      title,
      slug: slugFromLink(link),
      excerpt: stripTags(xmlTag(item, 'description')).slice(0, 500) || null,
      contentBlocks: bodyToBlocks(body),
      status: 'draft',
      publishedAt: toIso(xmlTag(item, 'pubDate') || xmlTag(item, 'dc:date')),
      tags: [...item.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)].map((m) => stripTags(decodeXml(m[1]!))).filter(Boolean),
    }));
  }
  for (const entry of xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) ?? []) {
    const title = stripTags(xmlTag(entry, 'title')) || 'Untitled';
    const link = /<link[^>]*href="([^"]+)"/i.exec(entry)?.[1] ?? '';
    const body = xmlTag(entry, 'content') || xmlTag(entry, 'summary');
    posts.push(makePost({
      title,
      slug: slugFromLink(decodeXml(link)),
      excerpt: stripTags(xmlTag(entry, 'summary')).slice(0, 500) || null,
      contentBlocks: bodyToBlocks(body),
      status: 'draft',
      publishedAt: toIso(xmlTag(entry, 'published') || xmlTag(entry, 'updated')),
      tags: [...entry.matchAll(/<category[^>]*term="([^"]+)"/gi)].map((m) => decodeXml(m[1]!)).filter(Boolean),
    }));
  }
  return posts.slice(0, GENERIC_IMPORT_MAX_ROWS);
}

/**
 * Ghost visibility (`public` | `members` | `paid` | `tiers`) -> Mayo visibility.
 * Anything restricted, and any unrecognised non-empty value, becomes
 * members-only: an import must never widen access to a post. Only an explicit
 * `public` (or an old export with no field) stays public.
 */
function ghostVisibility(raw: unknown): GenericVisibility {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === '' || value === 'public' ? 'public' : 'members';
}

/** Ghost's JSON export (`db[0].data.posts`, tags joined through `posts_tags`). */
export function parseGhostExport(jsonText: string): GenericPost[] {
  const parsed = JSON.parse(jsonText) as { db?: Array<{ data?: Record<string, unknown> }> };
  const data = parsed.db?.[0]?.data;
  if (!data || !Array.isArray(data.posts)) throw new Error('This is not a Ghost export (no db[0].data.posts).');
  const tagName = new Map<string, string>();
  for (const tag of (data.tags as Array<Record<string, unknown>> | undefined) ?? []) {
    if (tag.id) tagName.set(String(tag.id), String(tag.name ?? tag.slug ?? ''));
  }
  const tagsOf = new Map<string, string[]>();
  for (const link of (data.posts_tags as Array<Record<string, unknown>> | undefined) ?? []) {
    const name = tagName.get(String(link.tag_id));
    if (name) tagsOf.set(String(link.post_id), [...(tagsOf.get(String(link.post_id)) ?? []), name]);
  }
  return (data.posts as Array<Record<string, unknown>>).slice(0, GENERIC_IMPORT_MAX_ROWS).map((post) => makePost({
    title: String(post.title ?? 'Untitled'),
    slug: String(post.slug ?? ''),
    excerpt: String(post.custom_excerpt ?? post.excerpt ?? '') || null,
    contentBlocks: bodyToBlocks(String(post.html ?? '')),
    status: toStatus(post.status),
    visibility: ghostVisibility(post.visibility),
    publishedAt: toIso(post.published_at ?? post.created_at),
    tags: tagsOf.get(String(post.id)) ?? [],
    postTypeSlug: post.type === 'page' ? 'page' : 'post',
  }));
}


// ---------------------------------------------------------------------------
// HTML / Medium export (one post per file)
// ---------------------------------------------------------------------------

const HTML_ENTITIES: Record<string, string> = {
  ...XML_ENTITIES, nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  hellip: '…', mdash: '—', ndash: '–', copy: '©', reg: '®', trade: '™',
  eacute: 'é', agrave: 'à', ccedil: 'ç', ouml: 'ö', uuml: 'ü', auml: 'ä',
};

function decodeHtml(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X' ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return HTML_ENTITIES[ent.toLowerCase()] ?? whole;
  });
}

function htmlText(html: string): string {
  return decodeHtml(stripTags(html)).replace(/\s+/g, ' ').trim();
}

function metaContent(html: string, key: string): string {
  const m = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, 'i').exec(html);
  const content = m ? /content=["']([^"']*)["']/i.exec(m[0])?.[1] ?? '' : '';
  return decodeHtml(content).trim();
}

/**
 * One HTML post: a Medium export file (`h-entry` / `e-content`), or any page
 * with an `<article>`. Title, subtitle, date, canonical slug and tag links
 * are read; header/footer/navigation and scripts never become content.
 * Imported as a draft, like feeds.
 */
export function parseHtmlPost(html: string, filename?: string): GenericPost {
  const canonical = /<link[^>]+rel=["']canonical["'][^>]*>/i.exec(html)?.[0] ?? '';
  const canonicalUrl = /href=["']([^"']+)["']/i.exec(canonical)?.[1] ?? metaContent(html, 'og:url');
  const h1 = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? '';
  const titleTag = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const title = htmlText(h1) || metaContent(html, 'og:title') || htmlText(titleTag).replace(/\s*[|\u2013-]\s*Medium\s*$/i, '')
    || (filename ? filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : 'Untitled');
  const subtitle = /<section[^>]+class=["'][^"']*p-summary[^"']*["'][^>]*>([\s\S]*?)<\/section>/i.exec(html)?.[1] ?? '';
  const excerpt = htmlText(subtitle) || metaContent(html, 'og:description') || metaContent(html, 'description') || null;
  const publishedAt = toIso(/<time[^>]+datetime=["']([^"']+)["']/i.exec(html)?.[1] ?? metaContent(html, 'article:published_time'));
  const tags = [...html.matchAll(/<a\s[^>]*href=["'][^"']*\/tag\/([^"'/?#]+)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map((m) => htmlText(m[2]!) || decodeURIComponent(m[1]!).replace(/-/g, ' '))
    .filter(Boolean)
    .slice(0, 50);

  let body = /<section[^>]+class=["'][^"']*e-content[^"']*["'][^>]*>([\s\S]*?)<\/section>/i.exec(html)?.[1]
    ?? /<article(?:\s[^>]*)?>([\s\S]*?)<\/article>/i.exec(html)?.[1]
    ?? /<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/i.exec(html)?.[1]
    ?? html;
  body = body
    .replace(/<(script|style|nav|header|footer|form|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<section[^>]+class=["'][^"']*p-summary[^"']*["'][^>]*>[\s\S]*?<\/section>/i, ' ');
  // The title heading is the post title, not body content.
  body = body.replace(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/i, (whole, inner: string) => (htmlText(inner) === title ? ' ' : whole));
  // Medium wraps images in figure/figcaption; the block parser keeps the image.
  const slug = slugFromLink(canonicalUrl).replace(/-[0-9a-f]{8,}$/i, '');
  return makePost({
    title,
    slug,
    excerpt: excerpt ? excerpt.slice(0, 500) : null,
    contentBlocks: bodyToBlocks(body),
    status: 'draft',
    publishedAt,
    tags: [...new Set(tags)],
  });
}

// ---------------------------------------------------------------------------
// Format detection + parse dispatch
// ---------------------------------------------------------------------------

export function detectGenericFormat(content: string, filename?: string): GenericImportFormat | null {
  const name = (filename ?? '').toLowerCase();
  if (name.endsWith('.csv')) return 'csv';
  if (/\.(html|htm)$/.test(name)) return 'html';
  if (/\.(md|markdown)$/.test(name)) return 'markdown';
  const trimmed = content.trimStart();
  if (trimmed.includes('wordpress.org/export')) return null; // WXR has its own importer
  if (trimmed.startsWith('[')) return 'json';
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(content) as { db?: unknown };
      return Array.isArray(parsed.db) ? 'ghost' : null;
    } catch {
      return null;
    }
  }
  if (/^<(rss|feed)[\s>]/i.test(trimmed) || trimmed.startsWith('<?xml')) return 'rss';
  if (/^---\n/.test(trimmed) || /^#{1,6}\s/.test(trimmed)) return 'markdown';
  if (/^<!doctype html|^<html[\s>]/i.test(trimmed) || trimmed.includes('e-content')) return 'html';
  return null;
}

export function parseGenericImport(
  content: string,
  format: GenericImportFormat,
  filename?: string
): { posts: GenericPost[]; errors: GenericImportReport['errors'] } {
  switch (format) {
    case 'csv':
      return rowsToPosts(parseCsv(content));
    case 'json': {
      const parsed: unknown = JSON.parse(content);
      if (!Array.isArray(parsed)) {
        throw new Error('A JSON import must be an array of rows, like [{"title": "...", "content": "..."}]. A Mayo export goes through the WordPress/Mayo import instead.');
      }
      return rowsToPosts(parsed.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null));
    }
    case 'markdown':
      return { posts: [parseMarkdownPost(content, filename)], errors: [] };
    case 'rss': {
      const posts = parseFeed(content);
      if (posts.length === 0) throw new Error('No items or entries were found in this feed file.');
      return { posts, errors: [] };
    }
    case 'ghost':
      return { posts: parseGhostExport(content), errors: [] };
    case 'html':
      return { posts: [parseHtmlPost(content, filename)], errors: [] };
  }
}

// ---------------------------------------------------------------------------
// Zip archives (a folder of Markdown posts, a Medium-style export without the HTML)
// ---------------------------------------------------------------------------

const ZIP_MAX_ENTRIES = 500;
const ZIP_MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const ZIP_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const ZIP_IMPORTABLE = /\.(md|markdown|csv|json|xml|rss|atom)$/i;

/**
 * Posts from a zip archive: every Markdown/CSV/JSON/feed/Ghost entry is parsed on its
 * own, in name order so numbering is the same on every run. Entries are only read in
 * memory (never written to disk, so a crafted name cannot escape anywhere); images and
 * other files are ignored, a zip inside the zip is reported, and the entry/size caps
 * keep a zip bomb from expanding past the upload limit.
 */
export function parseGenericZipImport(buffer: Buffer): {
  posts: GenericPost[];
  errors: GenericImportReport['errors'];
  files: number;
} {
  let entries;
  try {
    entries = new AdmZip(buffer).getEntries();
  } catch {
    throw new Error('This file is not a readable zip archive.');
  }
  if (entries.length > ZIP_MAX_ENTRIES) {
    throw new Error(`This zip has more than ${ZIP_MAX_ENTRIES} files. Split it into smaller archives.`);
  }
  const posts: GenericPost[] = [];
  const errors: GenericImportReport['errors'] = [];
  let files = 0;
  let totalBytes = 0;
  const sorted = [...entries].sort((a, b) => a.entryName.localeCompare(b.entryName));
  for (const entry of sorted) {
    const name = entry.entryName.replace(/\\/g, '/');
    const base = name.split('/').pop() ?? '';
    if (entry.isDirectory || name.startsWith('__MACOSX/') || base.startsWith('.')) continue;
    if (/\.zip$/i.test(base)) {
      errors.push({ item: name, error: 'A zip inside a zip is not imported. Unzip it and import its files.' });
      continue;
    }
    if (!ZIP_IMPORTABLE.test(base)) continue;
    const size = entry.header.size;
    if (size > ZIP_MAX_ENTRY_BYTES) {
      errors.push({ item: name, error: 'This file is larger than 5 MB and was skipped.' });
      continue;
    }
    totalBytes += size;
    if (totalBytes > ZIP_MAX_TOTAL_BYTES) {
      errors.push({ item: name, error: 'The archive expands past 25 MB; the rest was skipped.' });
      break;
    }
    try {
      const content = entry.getData().toString('utf8');
      const format = detectGenericFormat(content, base);
      if (!format) {
        errors.push({ item: name, error: 'This file was not recognised as Markdown, CSV, JSON, a feed or a Ghost export.' });
        continue;
      }
      const parsed = parseGenericImport(content, format, base);
      files += 1;
      posts.push(...parsed.posts);
      errors.push(...parsed.errors.map((e) => ({ item: `${name}: ${e.item}`, error: e.error })));
      if (posts.length > GENERIC_IMPORT_MAX_ROWS) {
        throw new Error(`This archive carries more than ${GENERIC_IMPORT_MAX_ROWS} posts. Split it into smaller archives.`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Split it into smaller')) throw err;
      errors.push({ item: name, error: err instanceof Error ? err.message : 'This file could not be read.' });
    }
  }
  if (files === 0 && errors.length === 0) {
    throw new Error('No Markdown, CSV, JSON, feed or Ghost files were found in this zip.');
  }
  return { posts, errors, files };
}

// ---------------------------------------------------------------------------
// Same-title posts: numbering by content, not by title alone
// ---------------------------------------------------------------------------

export interface ImportSlugCandidate {
  title: string;
  excerpt: string | null;
  contentBlocks: Array<Record<string, unknown>>;
  publishedAt: string | null;
}

function importFingerprint(post: ImportSlugCandidate): string {
  return createHash('sha256')
    .update(JSON.stringify([post.title, post.excerpt ?? null, post.contentBlocks]))
    .digest('hex');
}

function sameImportedPost(a: ImportSlugCandidate, b: ImportSlugCandidate): boolean {
  if (importFingerprint(a) !== importFingerprint(b)) return false;
  // The same words on a different day are a different post; a missing date never proves a difference
  // (an undated import is stamped with the import time when it is written).
  return !a.publishedAt || !b.publishedAt || a.publishedAt === b.publishedAt;
}

/**
 * Picks the address for one imported post, or null when this exact post is already here.
 * Distinct posts that share a title (two Gujarati posts called the same thing slugify
 * alike) are numbered `slug`, `slug-2`, ... in file order, so a repeat run finds each
 * one at its numbered address and skips it instead of importing a copy.
 */
export async function resolveImportSlug(
  post: GenericPost,
  seen: Map<string, ImportSlugCandidate>,
  lookup: (slug: string) => Promise<ImportSlugCandidate | null>,
): Promise<string | null> {
  const wanted = post.slug;
  for (let n = 1; n <= 1000; n++) {
    const slug = n === 1 ? wanted : `${wanted}-${n}`;
    const key = `${post.postTypeSlug}/${slug}`;
    const inFile = seen.get(key);
    if (inFile) {
      if (sameImportedPost(inFile, post)) return null;
      continue;
    }
    const onSite = await lookup(slug);
    if (onSite) {
      if (sameImportedPost(onSite, post)) {
        seen.set(key, post);
        return null;
      }
      continue;
    }
    seen.set(key, post);
    post.slug = slug;
    return slug;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Write path
// ---------------------------------------------------------------------------

export interface GenericImportOptions {
  /** Dry run: count what would happen, write nothing. */
  preview?: boolean;
  /** The SQLite handle, when the site runs on SQLite: imported posts join the search index. */
  sqlite?: Database.Database;
  onProgress?: (done: number, total: number) => void;
}

export async function importGenericPosts(
  db: MayoDB,
  posts: GenericPost[],
  actorUserId: string,
  options: GenericImportOptions = {}
): Promise<GenericImportReport> {
  const { customPostTypes, posts: postsTable, postTerms, taxonomies, terms } = schemaFor(db);
  const report: GenericImportReport = {
    imported: 0, skippedDuplicates: 0, importedTerms: 0, preview: Boolean(options.preview), errors: [],
  };
  const nowIso = new Date().toISOString();
  const knownTypes = new Map<string, boolean>();
  const termIds = new Map<string, string | null>();

  const ensureTerm = async (taxonomySlug: string, name: string): Promise<string | null> => {
    const slug = slugifyText(name);
    if (!slug) return null;
    const key = `${taxonomySlug}/${slug}`;
    if (termIds.has(key)) return termIds.get(key)!;
    const taxonomy = await execGet(db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.slug, taxonomySlug)));
    if (!taxonomy) { termIds.set(key, null); return null; }
    const existing = await execGet(db.select({ id: terms.id }).from(terms)
      .where(and(eq(terms.taxonomySlug, taxonomySlug), eq(terms.slug, slug))));
    const id = existing?.id ?? randomUUID();
    if (!existing) {
      if (!options.preview) {
        await execRun(db.insert(terms).values({ id, taxonomySlug, name: name.slice(0, 200), slug, createdAt: nowIso }));
      }
      report.importedTerms += 1;
    }
    termIds.set(key, id);
    return id;
  };

  const seen = new Map<string, ImportSlugCandidate>();
  let done = 0;
  for (const post of posts) {
    try {
      if (!knownTypes.has(post.postTypeSlug)) {
        const type = await execGet(db.select({ slug: customPostTypes.slug }).from(customPostTypes)
          .where(eq(customPostTypes.slug, post.postTypeSlug)));
        knownTypes.set(post.postTypeSlug, Boolean(type));
      }
      if (!knownTypes.get(post.postTypeSlug)) {
        report.errors.push({ item: post.title, error: `There is no post type "${post.postTypeSlug}" on this site.` });
        continue;
      }
      // Distinct posts sharing a title are numbered; only the exact same post is a duplicate.
      const allocated = await resolveImportSlug(post, seen, async (slug) => {
        const row = await execGet(
          db.select({
            title: postsTable.title,
            excerpt: postsTable.excerpt,
            contentBlocks: postsTable.contentBlocks,
            publishedAt: postsTable.publishedAt,
          }).from(postsTable)
            .where(and(eq(postsTable.postTypeSlug, post.postTypeSlug), eq(postsTable.slug, slug))),
        );
        if (!row) return null;
        let blocks: Array<Record<string, unknown>> = [];
        try {
          const parsed = JSON.parse(row.contentBlocks) as unknown;
          if (Array.isArray(parsed)) blocks = parsed as Array<Record<string, unknown>>;
        } catch {
          blocks = [];
        }
        return { title: row.title, excerpt: row.excerpt ?? null, contentBlocks: blocks, publishedAt: row.publishedAt ?? null };
      });
      if (!allocated) { report.skippedDuplicates += 1; continue; }
      const check = validateContentBlocks(post.contentBlocks);
      if (!check.valid) {
        report.errors.push({ item: post.title, error: check.message });
        continue;
      }
      const itemTerms: string[] = [];
      for (const name of post.categories) {
        const id = await ensureTerm('category', name);
        if (id) itemTerms.push(id);
      }
      for (const name of post.tags) {
        const id = await ensureTerm('post_tag', name);
        if (id) itemTerms.push(id);
      }
      if (!options.preview) {
        const row = {
          id: randomUUID(),
          postTypeSlug: post.postTypeSlug,
          title: post.title,
          slug: post.slug,
          excerpt: post.excerpt,
          contentBlocks: JSON.stringify(post.contentBlocks),
          status: post.status,
          visibility: post.visibility,
        };
        const publishedAt = post.status === 'published' || post.status === 'scheduled'
          ? post.publishedAt ?? nowIso
          : post.publishedAt;
        // One post is written whole or not at all; a crash mid-file leaves whole posts only,
        // and the next run skips them by slug (that is the resume story).
        await execTransaction(db, async (tx) => {
          await execRun(tx.insert(postsTable).values({
            ...row, authorId: actorUserId, publishedAt, createdAt: post.publishedAt ?? nowIso, updatedAt: nowIso,
          }));
          for (const termId of itemTerms) {
            await execRun(tx.insert(postTerms).values({ postId: row.id, termId }).onConflictDoNothing());
          }
          if (options.sqlite) syncPostToFts(options.sqlite, row);
        });
      }
      report.imported += 1;
    } catch (err) {
      report.errors.push({ item: post.title, error: err instanceof Error ? err.message : 'Unknown import error' });
    }
    options.onProgress?.(++done, posts.length);
    await new Promise(setImmediate);
  }
  if (!options.preview && report.imported > 0) publicRouteCache.invalidateAll();
  return report;
}

// ---------------------------------------------------------------------------
// CSV into a model
// ---------------------------------------------------------------------------

export interface ModelImportReport {
  imported: number;
  preview: boolean;
  unknownColumns: string[];
  errors: Array<{ item: string; error: string }>;
}

/** CSV cell -> the value the field expects. Empty stays empty (the record rules decide if that is allowed). */
function coerceCell(type: string, raw: string): unknown {
  const text = raw.trim();
  if (text === '') return '';
  switch (type) {
    case 'number':
    case 'decimal': {
      const n = Number(text);
      if (!Number.isFinite(n)) throw new Error(`"${raw}" is not a number.`);
      return type === 'number' ? n : text;
    }
    case 'boolean':
      if (/^(true|1|yes|y)$/i.test(text)) return true;
      if (/^(false|0|no|n)$/i.test(text)) return false;
      throw new Error(`"${raw}" is not true or false.`);
    case 'json':
      try { return JSON.parse(text) as unknown; } catch { throw new Error('A json column must hold valid JSON.'); }
    case 'manyToMany':
      return splitList(text);
    default:
      return raw;
  }
}

export async function importCsvIntoModel(
  conn: DatabaseConnection,
  modelSlug: string,
  csvText: string,
  options: { preview?: boolean; actor?: ModelActor | null } = {}
): Promise<ModelImportReport> {
  const model = await getModel(conn, modelSlug);
  if (!model) throw new Error(`There is no model "${modelSlug}" on this site.`);
  const rows = parseCsv(csvText);
  const fields = new Map(model.fields.filter((f) => f.type !== 'computed').map((f) => [f.name, f]));
  const columns = rows.length ? Object.keys(rows[0]!) : [];
  const unknownColumns = columns.filter((c) => c !== 'status' && !fields.has(c));
  const report: ModelImportReport = { imported: 0, preview: Boolean(options.preview), unknownColumns, errors: [] };
  if (rows.length > GENERIC_IMPORT_MAX_ROWS) {
    report.errors.push({ item: 'File', error: `Only the first ${GENERIC_IMPORT_MAX_ROWS} rows were read. Split the file and import the rest.` });
  }
  for (const [i, row] of rows.slice(0, GENERIC_IMPORT_MAX_ROWS).entries()) {
    try {
      const input: Record<string, unknown> = {};
      for (const [name, field] of fields) {
        if (row[name] !== undefined) input[name] = coerceCell(field.type, row[name]!);
      }
      if (model.publishable && row.status) input.status = toStatus(row.status) === 'published' ? 'published' : 'draft';
      if (options.preview) {
        const parsed = recordSchema(model).safeParse(input);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new Error(`${issue?.path.join('.') || 'row'}: ${issue?.message ?? 'not valid'}`);
        }
      } else {
        await createRecord(conn, modelSlug, input, { canPublish: true, actor: options.actor ?? null });
      }
      report.imported += 1;
    } catch (err) {
      report.errors.push({ item: `Row ${i + 2}`, error: err instanceof Error ? err.message : 'Unknown import error' });
    }
  }
  return report;
}
