/**
 * @module services/themes/sample-content.ts
 * @description Sample content for a theme: a theme ZIP may carry `sample-content.json` (pages, posts,
 * terms). The owner sees what would be added, adds it in one step, and can take it away again; only
 * items that were not edited since are removed. Adding twice adds nothing twice.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { deletePostFromFts, syncPostToFts } from '../content/search-service.js';

export const SAMPLE_CONTENT_FILE = 'sample-content.json';
export const SAMPLE_CONTENT_MAX_BYTES = 2_000_000;
const MAX_POSTS = 200;
const MAX_TERMS = 100;
/** Rendering walks the block tree recursively, so a sample file may not nest (or hold) without bound. */
const MAX_CONTENT_DEPTH = 50;
const MAX_CONTENT_NODES = 20_000;

const slug = z.string().min(1).max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lower-case letters, numbers and dashes');

const SampleTerm = z.object({
  taxonomy: z.enum(['category', 'tag', 'post_tag']),
  name: z.string().min(1).max(200),
  slug,
});

const SamplePost = z.object({
  type: z.enum(['post', 'page']),
  slug,
  title: z.string().min(1).max(500),
  excerpt: z.string().max(5000).optional(),
  /** A TipTap document: `{ "type": "doc", "content": [...] }`. */
  content: z.object({ type: z.literal('doc'), content: z.array(z.unknown()).max(2000).optional() }).passthrough(),
  /** `category:news` style references to terms of the same file. */
  terms: z.array(z.string().max(300)).max(20).optional(),
});

export const SampleContentSchema = z.object({
  version: z.literal(1),
  terms: z.array(SampleTerm).max(MAX_TERMS).optional(),
  posts: z.array(SamplePost).max(MAX_POSTS).optional(),
});
export type SampleContent = z.infer<typeof SampleContentSchema>;

/** Reads and checks the file text; every problem is one plain sentence. */
export function parseSampleContent(text: string): SampleContent {
  if (Buffer.byteLength(text) > SAMPLE_CONTENT_MAX_BYTES) throw new Error('The sample content file is too large.');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('The sample content file is not valid JSON.');
  }
  const parsed = SampleContentSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`The sample content file is not valid (${issue?.path.join('.') || 'file'}: ${issue?.message ?? 'wrong type'}).`);
  }
  const known = new Set<string>();
  for (const t of parsed.data.terms ?? []) {
    const key = `${dbTaxonomy(t.taxonomy)}:${t.slug}`;
    if (known.has(key)) throw new Error(`The sample content file is not valid (term "${key}" is listed twice).`);
    known.add(key);
    for (const ref of termRefs(t.taxonomy, t.slug)) known.add(ref);
  }
  const seenPosts = new Set<string>();
  for (const p of parsed.data.posts ?? []) {
    const key = `${p.type}:${p.slug}`;
    if (seenPosts.has(key)) throw new Error(`The sample content file is not valid ("${key}" is listed twice).`);
    seenPosts.add(key);
    checkContentShape(p.content, p.slug);
    for (const ref of p.terms ?? []) {
      if (!known.has(ref)) throw new Error(`The sample content file is not valid (post "${p.slug}" uses the unknown term "${ref}").`);
    }
  }
  return parsed.data;
}

/** Bounds the block tree (depth and node count) with an explicit stack, so checking it cannot overflow either. */
function checkContentShape(content: unknown, slug: string): void {
  let nodes = 0;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: content, depth: 0 }];
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    if (depth > MAX_CONTENT_DEPTH) throw new Error(`The sample content file is not valid (post "${slug}" is nested too deep).`);
    if (++nodes > MAX_CONTENT_NODES) throw new Error(`The sample content file is not valid (post "${slug}" is too large).`);
    if (Array.isArray(value)) for (const item of value) stack.push({ value: item, depth: depth + 1 });
    else if (value && typeof value === 'object') for (const item of Object.values(value)) stack.push({ value: item, depth: depth + 1 });
  }
}

/** The taxonomy slug in the database: sample files may spell tags `tag` or `post_tag`. */
const dbTaxonomy = (taxonomy: string): string => (taxonomy === 'category' ? 'category' : 'post_tag');
/** Every reference spelling that names this term in a sample file. */
const termRefs = (taxonomy: string, slug: string): string[] =>
  taxonomy === 'category' ? [`category:${slug}`] : [`tag:${slug}`, `post_tag:${slug}`];

export interface SamplePlan {
  addPages: number;
  addPosts: number;
  addTerms: number;
  /** Items this site already has under the same address: they are left as they are. */
  skipped: string[];
}

interface ManifestTerm {
  id: string;
  /** As added; a term the owner renamed (or moved) since is theirs and stays on removal. Old manifests have only the id. */
  name?: string;
  slug?: string;
  taxonomySlug?: string;
}

interface Manifest {
  posts: Array<{ id: string; updatedAt: string }>;
  terms: ManifestTerm[];
}

const manifestKey = (theme: string) => `sample_content:${theme}`;

async function readManifest(db: MayoDB, theme: string): Promise<Manifest> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, manifestKey(theme))));
  if (!row?.value) return { posts: [], terms: [] };
  try {
    const m = JSON.parse(row.value) as { posts?: Manifest['posts']; terms?: Array<string | ManifestTerm> };
    const terms = (Array.isArray(m.terms) ? m.terms : [])
      .map((t) => (typeof t === 'string' ? { id: t } : t))
      .filter((t) => t && typeof t.id === 'string');
    return { posts: Array.isArray(m.posts) ? m.posts : [], terms };
  } catch {
    return { posts: [], terms: [] };
  }
}

async function writeManifest(db: MayoDB, siteSettings: ReturnType<typeof schemaFor>['siteSettings'], theme: string, m: Manifest): Promise<void> {
  const key = manifestKey(theme);
  if (m.posts.length === 0 && m.terms.length === 0) {
    await execRun(db.delete(siteSettings).where(eq(siteSettings.key, key)));
    return;
  }
  const value = JSON.stringify(m);
  const updatedAt = new Date().toISOString();
  await execRun(
    db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } })
  );
}

/** What adding would do, without writing anything. */
export async function planSampleContent(db: MayoDB, sample: SampleContent): Promise<SamplePlan> {
  const { posts, terms } = schemaFor(db);
  const plan: SamplePlan = { addPages: 0, addPosts: 0, addTerms: 0, skipped: [] };
  for (const t of sample.terms ?? []) {
    const hit = await execGet(db.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, dbTaxonomy(t.taxonomy)), eq(terms.slug, t.slug))));
    if (hit) plan.skipped.push(`${t.taxonomy}:${t.slug}`);
    else plan.addTerms += 1;
  }
  for (const p of sample.posts ?? []) {
    const hit = await execGet(db.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, p.type), eq(posts.slug, p.slug))));
    if (hit) plan.skipped.push(`${p.type}:${p.slug}`);
    else if (p.type === 'page') plan.addPages += 1;
    else plan.addPosts += 1;
  }
  return plan;
}

/** Adds the content and remembers the new ids. Items that exist already (same type and address) are never touched. */
export async function addSampleContent(
  db: MayoDB,
  theme: string,
  sample: SampleContent,
  actorUserId: string,
  options: { sqlite?: Database.Database } = {}
): Promise<SamplePlan> {
  const { posts, terms, postTerms, siteSettings } = schemaFor(db);
  const plan = await planSampleContent(db, sample);
  const manifest = await readManifest(db, theme);
  const now = new Date().toISOString();
  const added: Array<{ id: string; type: string; slug: string; title: string; excerpt: string | null; contentBlocks: string }> = [];

  await execTransaction(db, async (tx) => {
    const termIds = new Map<string, string>();
    for (const t of sample.terms ?? []) {
      const hit = await execGet(tx.select({ id: terms.id }).from(terms).where(and(eq(terms.taxonomySlug, dbTaxonomy(t.taxonomy)), eq(terms.slug, t.slug))));
      if (hit) {
        for (const ref of termRefs(t.taxonomy, t.slug)) termIds.set(ref, hit.id);
        continue;
      }
      const id = randomUUID();
      await execRun(tx.insert(terms).values({ id, taxonomySlug: dbTaxonomy(t.taxonomy), name: t.name, slug: t.slug }));
      for (const ref of termRefs(t.taxonomy, t.slug)) termIds.set(ref, id);
      manifest.terms.push({ id, name: t.name, slug: t.slug, taxonomySlug: dbTaxonomy(t.taxonomy) });
    }
    for (const p of sample.posts ?? []) {
      const hit = await execGet(tx.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, p.type), eq(posts.slug, p.slug))));
      if (hit) continue;
      const id = randomUUID();
      const contentBlocks = JSON.stringify(p.content.content ?? []);
      await execRun(tx.insert(posts).values({
        id,
        postTypeSlug: p.type,
        title: p.title,
        slug: p.slug,
        excerpt: p.excerpt ?? null,
        contentBlocks,
        authorId: actorUserId,
        status: 'published',
        visibility: 'public',
        publishedAt: now,
        createdAt: now,
        updatedAt: now,
      }));
      for (const ref of p.terms ?? []) {
        const termId = termIds.get(ref);
        if (termId) await execRun(tx.insert(postTerms).values({ postId: id, termId }).onConflictDoNothing());
      }
      manifest.posts.push({ id, updatedAt: now });
      added.push({ id, type: p.type, slug: p.slug, title: p.title, excerpt: p.excerpt ?? null, contentBlocks });
    }
    await writeManifest(tx, siteSettings, theme, manifest);
  });

  if (options.sqlite) {
    for (const a of added) {
      syncPostToFts(options.sqlite, { id: a.id, postTypeSlug: a.type, slug: a.slug, title: a.title, excerpt: a.excerpt, contentBlocks: a.contentBlocks, status: 'published', visibility: 'public' });
    }
  }
  publicRouteCache.invalidateAll();
  return plan;
}

export interface SampleRemoval {
  removed: number;
  /** Added items the owner has edited since: they stay. */
  kept: number;
}

/** Removes only what this theme's sample added and nobody edited since; terms go when no post uses them any more. */
export async function removeSampleContent(
  db: MayoDB,
  theme: string,
  options: { sqlite?: Database.Database } = {}
): Promise<SampleRemoval> {
  const { posts, terms, postTerms, siteSettings } = schemaFor(db);
  const manifest = await readManifest(db, theme);
  const result: SampleRemoval = { removed: 0, kept: 0 };
  const stillThere: Manifest = { posts: [], terms: [] };
  const removedIds: string[] = [];

  await execTransaction(db, async (tx) => {
    for (const item of manifest.posts) {
      const row = await execGet(tx.select({ id: posts.id, updatedAt: posts.updatedAt }).from(posts).where(eq(posts.id, item.id)));
      if (!row) continue; // already gone: nothing to remove or keep
      if (row.updatedAt !== item.updatedAt) {
        stillThere.posts.push(item);
        result.kept += 1;
        continue;
      }
      await execRun(tx.delete(postTerms).where(eq(postTerms.postId, item.id)));
      await execRun(tx.delete(posts).where(eq(posts.id, item.id)));
      removedIds.push(item.id);
      result.removed += 1;
    }
    if (manifest.terms.length > 0) {
      const ids = manifest.terms.map((t) => t.id);
      const used = await execAll(tx.select({ termId: postTerms.termId }).from(postTerms).where(inArray(postTerms.termId, ids)));
      const usedIds = new Set(used.map((u) => u.termId));
      for (const item of manifest.terms) {
        const row = await execGet(tx.select().from(terms).where(eq(terms.id, item.id)));
        if (!row) continue; // already gone
        const edited = item.name !== undefined && (row.name !== item.name || row.slug !== item.slug || row.taxonomySlug !== item.taxonomySlug);
        if (usedIds.has(item.id) || edited) stillThere.terms.push(item);
        else await execRun(tx.delete(terms).where(eq(terms.id, item.id)));
      }
    }
    await writeManifest(tx, siteSettings, theme, stillThere);
  });

  if (options.sqlite) for (const id of removedIds) deletePostFromFts(options.sqlite, id);
  publicRouteCache.invalidateAll();
  return result;
}

/** Reads `sample-content.json` from an installed theme folder; null when the theme has none. */
export function loadThemeSampleContent(themeDir: string): SampleContent | null {
  const file = join(themeDir, SAMPLE_CONTENT_FILE);
  if (!existsSync(file)) return null;
  const info = lstatSync(file);
  if (!info.isFile()) throw new Error('The sample content file is not valid (file: not a regular file).');
  if (info.size > SAMPLE_CONTENT_MAX_BYTES) throw new Error('The sample content file is too large.');
  return parseSampleContent(readFileSync(file, 'utf8'));
}

/** How many items this theme's sample added and are still there. */
export async function sampleContentAdded(db: MayoDB, theme: string): Promise<{ posts: number; terms: number }> {
  const m = await readManifest(db, theme);
  return { posts: m.posts.length, terms: m.terms.length };
}

/**
 * The `sample-content.json` entry for a compiled theme ZIP (`mayo theme:build`), validated so a broken
 * file fails the build instead of the owner's first click. Null when the theme carries none.
 */
export function sampleContentZipEntry(themeDir: string, slug: string): { name: string; data: Buffer } | null {
  const file = join(themeDir, SAMPLE_CONTENT_FILE);
  if (!existsSync(file)) return null;
  const info = lstatSync(file);
  if (!info.isFile()) throw new Error('The sample content file is not valid (file: not a regular file).');
  if (info.size > SAMPLE_CONTENT_MAX_BYTES) throw new Error('The sample content file is too large.');
  const data = readFileSync(file);
  parseSampleContent(data.toString('utf8'));
  return { name: `${slug}/${SAMPLE_CONTENT_FILE}`, data };
}
