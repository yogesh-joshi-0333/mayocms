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

import { stripTags } from '../../../shared/strip-tags.js';
import { createHash, randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
import type Database from 'better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { schemaFor, type DatabaseConnection, type MayoDB } from '../../db/client.js';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { validateContentBlocks } from '../content/block-validator.js';
import { syncPostToFts } from '../content/search-service.js';
import { extractPlainText, type TipTapNode } from '../content/tiptap-html.js';
import { slugifyImportedSlug, slugifyText } from '../slugify.js';
import { createRecord, getModel, recordSchema, type ModelActor } from '../schema/model-service.js';
import { htmlToBlocks, markdownToBlocks } from './markdown.js';
import { decodeHtml } from './html-entities.js';

export { markdownToBlocks };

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
  /** How many of `imported` are drafts: visitors do not see those yet. */
  drafts: number;
  skippedDuplicates: number;
  importedTerms: number;
  preview: boolean;
  /** Posts of the file this run did not reach (see GENERIC_IMPORT_POSTS_PER_RUN). Sending the same file again carries on. */
  remaining: number;
  errors: Array<{ item: string; error: string }>;
}

/** One CSV may add at most this many records to a model. */
export const GENERIC_IMPORT_MAX_ROWS = 1000;
/** One request writes at most this many new posts, so it ends before a proxy gives up on it. The 25 MB upload cap bounds the file. */
export const GENERIC_IMPORT_POSTS_PER_RUN = 1000;

const STATUS_MAP: Record<string, GenericStatus> = {
  publish: 'published', published: 'published', live: 'published',
  draft: 'draft', pending: 'pending', private: 'private',
  future: 'scheduled', scheduled: 'scheduled', archived: 'archived', archive: 'archived',
};

function toStatus(raw: unknown, fallback: GenericStatus = 'draft'): GenericStatus {
  if (raw === true) return 'draft';
  return STATUS_MAP[String(raw ?? '').trim().toLowerCase()] ?? fallback;
}

/** 15/03/2024, 15.03.2024 or 15-03-2024, with or without a time after it. */
const SHORT_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?=$|[ T,])/;

/** `dayFirst`: 04/03/2024 is 4 March. Dots are always written day first. */
function toIso(raw: unknown, dayFirst = false): string | null {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  const short = SHORT_DATE.exec(text);
  if (short) {
    const [a, b] = [short[1]!.padStart(2, '0'), short[3]!.padStart(2, '0')];
    const [day, month] = dayFirst || short[2] === '.' ? [a, b] : [b, a];
    text = `${short[4]}-${month}-${day}${text.slice(short[0].length).replace(/^,/, '')}`;
  }
  const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function splitList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    // A JSON list of term ids (WordPress REST `tags: [3, 5]`) names nothing here;
    // a list of term objects names them. Only words become terms.
    return raw.flatMap((v) => {
      if (typeof v === 'string') return [v];
      if (v && typeof v === 'object') {
        const term = v as Record<string, unknown>;
        const name = term.name ?? term.slug ?? term.title;
        return typeof name === 'string' ? [name] : [];
      }
      return [];
    }).map((v) => v.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 50);
  }
  return String(raw ?? '').split(/[;,|]/).map((v) => v.trim().replace(/^["']|["']$/g, '')).filter(Boolean).slice(0, 50);
}

/**
 * Visibility (`public` | `members` | `paid` | `tiers` | anything else) -> Mayo
 * visibility. Anything restricted, and any unrecognised non-empty value, becomes
 * members-only: an import must never widen access to a post. Only an explicit
 * `public` (or an old export with no field) stays public.
 */
function toVisibility(raw: unknown): GenericVisibility {
  const value = String(raw ?? '').trim().toLowerCase();
  return value === '' || value === 'public' ? 'public' : 'members';
}

/** A text field that may arrive wrapped, as WordPress REST writes it: `{ rendered: "..." }`. */
function textOf(raw: unknown): string {
  if (raw && typeof raw === 'object') {
    const rendered = (raw as Record<string, unknown>).rendered;
    return typeof rendered === 'string' ? rendered : '';
  }
  return raw === undefined || raw === null ? '' : String(raw);
}

/** A body that is HTML becomes blocks through the WordPress-import parser; plain text becomes paragraphs. */
function bodyToBlocks(body: string): Array<Record<string, unknown>> {
  const text = body.replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  if (/<[a-z][^>]*>/i.test(text)) return htmlToBlocks(text);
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

/** RFC 4180 CSV with a header row. Comma, semicolon or tab (detected from the header, or a spreadsheet `sep=` line), BOM and CRLF handled. */
export function parseCsv(text: string): Array<Record<string, string>> {
  let src = text.replace(/^﻿/, '');
  // A spreadsheet in a semicolon country writes `sep=;` before the header.
  const sep = /^sep=(.)\r?\n/i.exec(src);
  if (sep) src = src.slice(sep[0].length);
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = sep ? sep[1]! : count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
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
    if (value === undefined) continue;
    if (Array.isArray(value) ? value.length > 0 : textOf(value).trim() !== '') return value;
  }
  return undefined;
};

/** `firstRow`: the number a person sees for the first row (2 in a sheet with a header, 1 in a JSON list). */
export function rowsToPosts(rows: Array<Record<string, unknown> | unknown>, firstRow = 2): { posts: GenericPost[]; errors: GenericImportReport['errors'] } {
  const posts: GenericPost[] = [];
  const errors: GenericImportReport['errors'] = [];
  const objects = rows.filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null && !Array.isArray(r));
  const dateOf = (row: Record<string, unknown>) => pick(row, ['publishedat', 'published_at', 'date', 'published']);
  // One date with a day above 12 in front (15/03/2024) says how the whole file is written.
  const dayFirst = objects.some((row) => Number(SHORT_DATE.exec(String(dateOf(row) ?? '').trim())?.[1]) > 12);
  rows.forEach((rawRow, i) => {
    if (typeof rawRow !== 'object' || rawRow === null || Array.isArray(rawRow)) {
      errors.push({ item: `Row ${i + firstRow}`, error: 'This row is not an object of fields, so it was skipped.' });
      return;
    }
    const row = rawRow as Record<string, unknown>;
    const title = htmlText(textOf(pick(row, ['title', 'name', 'headline']))).trim();
    if (!title) {
      errors.push({ item: `Row ${i + firstRow}`, error: 'No title. Every row needs a title.' });
      return;
    }
    const draft = pick(row, ['draft']);
    const publishedAt = toIso(dateOf(row), dayFirst);
    const badDate = !publishedAt && dateOf(row) !== undefined;
    if (badDate) errors.push({ item: title, error: `The date "${String(dateOf(row)).slice(0, 40)}" was not understood, so this became a draft without a date. Write dates like 2024-03-15.` });
    const status = badDate || (draft !== undefined && ['true', '1', 'yes'].includes(String(draft).trim().toLowerCase()))
      ? 'draft' as const
      : toStatus(pick(row, ['status', 'state']));
    const excerptRaw = textOf(pick(row, ['excerpt', 'summary', 'description']));
    posts.push(makePost({
      title,
      slug: textOf(pick(row, ['slug', 'url', 'permalink'])),
      excerpt: (/<[a-z][^>]*>/i.test(excerptRaw) ? htmlText(excerptRaw) : excerptRaw) || null,
      contentBlocks: bodyToBlocks(textOf(pick(row, ['content', 'body', 'html', 'text']))),
      status,
      visibility: toVisibility(pick(row, ['visibility', 'access'])),
      publishedAt,
      tags: splitList(pick(row, ['tags', 'tag'])),
      categories: splitList(pick(row, ['categories', 'category'])),
      postTypeSlug: textOf(pick(row, ['type', 'posttype', 'post_type']) ?? 'post').trim() || 'post',
    }));
  });
  return { posts, errors };
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/** One Markdown file: optional `---` (YAML) or `+++` (TOML, Hugo) frontmatter (title, slug, date, tags, categories, draft/published/status, visibility, excerpt, type). `filename` may carry its folder (`my-trip/index.md`, `_drafts/note.md`). */
export function parseMarkdownPost(text: string, filename?: string): GenericPost {
  let body = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const meta: Record<string, string> = {};
  const toml = /^\+\+\+\n([\s\S]*?)\n\+\+\+\n?/.exec(body);
  if (toml) {
    body = body.slice(toml[0].length);
    for (const line of toml[1]!.split('\n')) {
      const m = /^([\w-]+)\s*=\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      const raw = m[2]!.trim();
      let value = raw.replace(/^\[|\]$/g, '');
      if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed === 'string') value = parsed;
        } catch {
          value = raw.slice(1, -1);
        }
      } else value = value.replace(/^'|'$/g, '');
      meta[m[1]!.toLowerCase()] = value;
    }
  }
  const front = toml ? null : /^---\n([\s\S]*?)\n---\n?/.exec(body);
  if (front) {
    body = body.slice(front[0].length);
    let listKey = '';
    for (const line of front[1]!.split('\n')) {
      const entry = /^\s*-\s+(.+)$/.exec(line);
      if (entry && listKey) {
        meta[listKey] = `${meta[listKey] ? `${meta[listKey]},` : ''}${entry[1]!.trim().replace(/^["']|["']$/g, '')}`;
        continue;
      }
      const m = /^([\w-]+):\s*(.*)$/.exec(line);
      if (m) listKey = m[2]!.trim() ? '' : m[1]!.toLowerCase();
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
  const headingText = firstHeading ? extractPlainText(firstHeading as TipTapNode).trim() : '';
  // Jekyll and many note folders put the date in front of the name: 2024-05-06-my-post.md.
  // A page bundle (`my-trip/index.md`) is named by its folder, and a `_drafts`
  // folder (Jekyll) holds drafts whatever the frontmatter says.
  const parts = (filename ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  const base = (parts[parts.length - 1] ?? '').replace(/\.[^.]+$/, '');
  const stem = /^(index|_index)$/i.test(base) ? parts[parts.length - 2] ?? base : base;
  const inDrafts = parts.slice(0, -1).some((p) => p.toLowerCase() === '_drafts');
  const [, fileDate, fileName = ''] = /^(\d{4}-\d{2}-\d{2})?[-_ ]?(.*)$/.exec(stem)!;
  const title = meta.title || headingText || fileName.replace(/[-_]+/g, ' ').trim() || 'Untitled';
  // The page shows the title itself; the same words as first heading would stand there twice.
  if (firstHeading && blocks[0] === firstHeading && headingText === title.trim()) blocks.shift();
  const truthy = (v?: string) => ['true', '1', 'yes'].includes((v ?? '').toLowerCase());
  const falsy = (v?: string) => ['false', '0', 'no'].includes((v ?? '').toLowerCase());
  const draft = inDrafts || truthy(meta.draft) || falsy(meta.published);
  const live = falsy(meta.draft) || truthy(meta.published);
  return makePost({
    title,
    slug: meta.slug || (fileDate || stem !== base ? fileName : ''),
    excerpt: meta.excerpt || meta.description || null,
    contentBlocks: blocks,
    status: draft ? 'draft' : toStatus(meta.status, live ? 'published' : 'draft'),
    visibility: toVisibility(meta.visibility),
    publishedAt: toIso(meta.date ?? meta.published_at ?? fileDate),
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
    const title = htmlText(xmlTag(item, 'title')) || 'Untitled';
    const link = xmlTag(item, 'link');
    const body = xmlTag(item, 'content:encoded') || xmlTag(item, 'description');
    posts.push(makePost({
      title,
      slug: slugFromLink(link),
      excerpt: htmlText(xmlTag(item, 'description')).slice(0, 500) || null,
      contentBlocks: bodyToBlocks(body),
      status: 'draft',
      publishedAt: toIso(xmlTag(item, 'pubDate') || xmlTag(item, 'dc:date')),
      tags: [...item.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)].map((m) => htmlText(decodeXml(m[1]!))).filter(Boolean),
    }));
  }
  for (const entry of xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) ?? []) {
    const title = htmlText(xmlTag(entry, 'title')) || 'Untitled';
    // An entry may name itself first (`rel="self"` is the feed); the post's own
    // address is the alternate link, or a link with no relation at all.
    const links = [...entry.matchAll(/<link\b[^>]*>/gi)].map((m) => ({
      href: /href="([^"]+)"/i.exec(m[0])?.[1] ?? '',
      rel: (/rel="([^"]+)"/i.exec(m[0])?.[1] ?? '').toLowerCase(),
    })).filter((l) => l.href);
    const link = (links.find((l) => l.rel === 'alternate') ?? links.find((l) => !l.rel) ?? links[0])?.href ?? '';
    const body = xmlTag(entry, 'content') || xmlTag(entry, 'summary');
    posts.push(makePost({
      title,
      slug: slugFromLink(decodeXml(link)),
      excerpt: htmlText(xmlTag(entry, 'summary')).slice(0, 500) || null,
      contentBlocks: bodyToBlocks(body),
      status: 'draft',
      publishedAt: toIso(xmlTag(entry, 'published') || xmlTag(entry, 'updated')),
      tags: [...entry.matchAll(/<category[^>]*term="([^"]+)"/gi)].map((m) => decodeXml(m[1]!)).filter(Boolean),
    }));
  }
  return posts;
}

/** Ghost's JSON export (`db[0].data.posts`, tags joined through `posts_tags`). */
export function parseGhostExport(jsonText: string): GenericPost[] {
  const parsed = JSON.parse(jsonText) as { db?: Array<{ data?: Record<string, unknown> }> };
  const data = parsed.db?.[0]?.data;
  if (!data || !Array.isArray(data.posts)) throw new Error('This is not a Ghost export (no db[0].data.posts).');
  const tagName = new Map<string, string>();
  for (const tag of (data.tags as Array<Record<string, unknown>> | undefined) ?? []) {
    // Ghost internal tags (`#...`, visibility internal) organise the old site's
    // back room; they are not public terms here.
    const name = String(tag.name ?? tag.slug ?? '');
    if (tag.id && String(tag.visibility ?? '').toLowerCase() !== 'internal' && !name.startsWith('#')) {
      tagName.set(String(tag.id), name);
    }
  }
  const tagsOf = new Map<string, string[]>();
  for (const link of (data.posts_tags as Array<Record<string, unknown>> | undefined) ?? []) {
    const name = tagName.get(String(link.tag_id));
    if (name) tagsOf.set(String(link.post_id), [...(tagsOf.get(String(link.post_id)) ?? []), name]);
  }
  return (data.posts as Array<Record<string, unknown>>).map((post) => makePost({
    title: String(post.title ?? 'Untitled'),
    slug: String(post.slug ?? ''),
    excerpt: String(post.custom_excerpt ?? post.excerpt ?? '') || null,
    // Ghost writes its own address as a placeholder; without it links and pictures were refused as unsafe.
    contentBlocks: bodyToBlocks(String(post.html ?? '').replaceAll('__GHOST_URL__', '')
      .replace(/<div class="kg-callout-emoji">([^<]*)<\/div>\s*<div class="kg-callout-text">([\s\S]*?)<\/div>/g, '<p>$1 $2</p>')),
    status: toStatus(post.status),
    visibility: toVisibility(post.visibility),
    publishedAt: toIso(post.published_at ?? post.created_at),
    tags: tagsOf.get(String(post.id)) ?? [],
    postTypeSlug: post.type === 'page' ? 'page' : 'post',
  }));
}


// ---------------------------------------------------------------------------
// HTML / Medium export (one post per file)
// ---------------------------------------------------------------------------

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
    || (filename ? filename.replace(/\\/g, '/').split('/').pop()!.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : 'Untitled');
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
  if (/\.(csv|tsv)$/.test(name)) return 'csv';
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
  if (/^(---|\+\+\+)\n/.test(trimmed) || /^#{1,6}\s/.test(trimmed)) return 'markdown';
  if (/^<!doctype html|^<html[\s>]/i.test(trimmed) || trimmed.includes('e-content')) return 'html';
  return null;
}

/**
 * Posts whose pictures point at files beside the text (`images/beach.png`):
 * the picture files do not come along, so say so instead of dropping the
 * picture in silence. Read from the source text, because a relative picture
 * address is refused by the sanitizer
 * by the sanitizer and leaves no block behind, so the blocks alone cannot
 * tell that a picture was there.
 */
function sourcePictureWarning(content: string): GenericImportReport['errors'] {
  const refs = [
    ...content.matchAll(/!\[[^\]]*\]\(\s*<?([^\s()>]+)/g),
    ...content.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi),
  ].map((m) => m[1]!);
  const local = refs.filter((src) => !/^(https?:)?\/\//i.test(src) && !src.startsWith('/') && !/^data:/i.test(src));
  return local.length
    ? [{ item: 'Pictures', error: `This post points to ${local.length} picture ${local.length === 1 ? 'file' : 'files'} beside the text (like ${local[0]}). Those files are not imported: upload the pictures to the media library and change the addresses (Tools → Find and replace).` }]
    : [];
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
      return rowsToPosts(parsed, 1);
    }
    case 'markdown': {
      const posts = [parseMarkdownPost(content, filename)];
      return { posts, errors: sourcePictureWarning(content) };
    }
    case 'rss': {
      const posts = parseFeed(content);
      if (posts.length === 0) throw new Error('No items or entries were found in this feed file.');
      return { posts, errors: [] };
    }
    case 'ghost': {
      const posts = parseGhostExport(content);
      const pictures = posts.filter((p) => JSON.stringify(p.contentBlocks).includes('"/content/images/')).length;
      return { posts, errors: pictures ? [{ item: 'Pictures', error: `A Ghost export holds no picture files. ${pictures} ${pictures === 1 ? 'post points' : 'posts point'} to /content/images/: upload the pictures and change the addresses (Tools → Find and replace).` }] : [] };
    }
    case 'html': {
      const posts = [parseHtmlPost(content, filename)];
      return { posts, errors: sourcePictureWarning(content) };
    }
  }
}

// ---------------------------------------------------------------------------
// Zip archives (a folder of Markdown posts, a Medium export of HTML posts)
// ---------------------------------------------------------------------------

const ZIP_MAX_ENTRIES = 500;
const ZIP_MAX_ENTRY_BYTES = 5 * 1024 * 1024;
const ZIP_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const ZIP_IMPORTABLE = /\.(md|markdown|csv|tsv|json|xml|rss|atom|html|htm)$/i;

/** Text of an uploaded file: UTF-8, or UTF-16 with its byte-order mark (a spreadsheet's "Unicode text" export). */
export function decodeImportText(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buffer.toString('utf8');
}

/**
 * Posts from a zip archive: every Markdown/CSV/JSON/feed/Ghost/HTML entry is parsed on its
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
  // A Medium export is a zip of HTML: the stories live under posts/, while
  // profile/, bookmarks/, claps/ and friends are account pages, not posts.
  // When posts/ HTML exists, only it is imported; a plain folder of HTML
  // pages (no posts/) imports every page.
  const inPostsFolder = (name: string) => name.replace(/\\/g, '/').split('/').slice(0, -1).includes('posts');
  const hasPostsHtml = sorted.some((e) => !e.isDirectory && /\.html?$/i.test(e.entryName) && inPostsFolder(e.entryName));
  // A real Medium export is known by its story markup; then nothing outside
  // posts/ is a post, whatever its file type (account JSON/CSV included).
  const isMedium = sorted.some((e) => {
    if (e.isDirectory || !/\.html?$/i.test(e.entryName) || !inPostsFolder(e.entryName) || e.header.size > ZIP_MAX_ENTRY_BYTES) return false;
    try {
      return /e-content|medium\.com/i.test(decodeImportText(e.getData()));
    } catch {
      return false;
    }
  });
  for (const entry of sorted) {
    const name = entry.entryName.replace(/\\/g, '/');
    const base = name.split('/').pop() ?? '';
    if (entry.isDirectory || name.startsWith('__MACOSX/') || base.startsWith('.')) continue;
    if (/\.zip$/i.test(base)) {
      errors.push({ item: name, error: 'A zip inside a zip is not imported. Unzip it and import its files.' });
      continue;
    }
    if (!ZIP_IMPORTABLE.test(base)) continue;
    if (isMedium && !inPostsFolder(name)) continue;
    if (hasPostsHtml && /\.html?$/i.test(base) && !inPostsFolder(name)) continue;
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
      const content = decodeImportText(entry.getData());
      const format = detectGenericFormat(content, base);
      if (!format) {
        errors.push({ item: name, error: 'This file was not recognised as Markdown, CSV, JSON, HTML, a feed or a Ghost export.' });
        continue;
      }
      // The whole path, not just the name: `my-trip/index.md` and `_drafts/` mean something.
      const parsed = parseGenericImport(content, format, name);
      files += 1;
      posts.push(...parsed.posts);
      errors.push(...parsed.errors.map((e) => ({ item: `${name}: ${e.item}`, error: e.error })));
    } catch (err) {
      errors.push({ item: name, error: err instanceof Error ? err.message : 'This file could not be read.' });
    }
  }
  if (files === 0 && errors.length === 0) {
    throw new Error('No Markdown, CSV, JSON, HTML, feed or Ghost files were found in this zip.');
  }
  return { posts, errors, files };
}

/**
 * Posts from several uploaded files at once (a Markdown folder, loose Medium
 * HTML, a zip among them): each file is read on its own, a zip is opened
 * wherever it stands in the list, and one bad file is reported without
 * stopping the rest. Nothing chosen is dropped in silence.
 */
export function parseGenericUploads(uploads: Array<{ name: string; buffer: Buffer }>): {
  posts: GenericPost[];
  errors: GenericImportReport['errors'];
  files: number;
  format: string;
} {
  const posts: GenericPost[] = [];
  const errors: GenericImportReport['errors'] = [];
  const formats = new Set<string>();
  let files = 0;
  for (const upload of uploads) {
    const name = upload.name || 'File';
    try {
      const isZip = /\.zip$/i.test(name) || upload.buffer.subarray(0, 2).toString('latin1') === 'PK';
      if (isZip) {
        const parsed = parseGenericZipImport(upload.buffer);
        posts.push(...parsed.posts);
        errors.push(...parsed.errors);
        files += parsed.files;
        formats.add('zip');
        continue;
      }
      const content = decodeImportText(upload.buffer);
      const format = detectGenericFormat(content, name);
      if (!format) throw new Error('This file was not recognised as Markdown, CSV, JSON, HTML, a feed or a Ghost export.');
      const parsed = parseGenericImport(content, format, name);
      posts.push(...parsed.posts);
      errors.push(...parsed.errors.map((e) => ({ item: `${name}: ${e.item}`, error: e.error })));
      files += 1;
      formats.add(format);
    } catch (err) {
      errors.push({ item: name, error: err instanceof Error ? err.message : 'The file could not be read.' });
    }
  }
  return { posts, errors, files, format: formats.size === 1 ? [...formats][0]! : 'files' };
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
    .update(JSON.stringify([post.title, post.excerpt?.replace(/\s+/g, '') ?? null, post.contentBlocks]))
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
    imported: 0, drafts: 0, skippedDuplicates: 0, importedTerms: 0, preview: Boolean(options.preview), remaining: 0, errors: [],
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
    if (!options.preview && report.imported >= GENERIC_IMPORT_POSTS_PER_RUN) {
      report.remaining = posts.length - done;
      break;
    }
    done += 1;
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
      if (post.status === 'draft') report.drafts += 1;
    } catch (err) {
      report.errors.push({ item: post.title, error: err instanceof Error ? err.message : 'Unknown import error' });
    }
    options.onProgress?.(done, posts.length);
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
