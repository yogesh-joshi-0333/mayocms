/**
 * @module services/themes/sample-content.ts
 * @description Sample content for a theme: a theme ZIP may carry `sample-content.json` (pages, posts,
 * terms, pictures). Pictures are files inside the theme folder, imported through the normal media
 * pipeline (sniffing, sanitizing, variants, quota); a post names one as `featuredImage`, and content
 * may point at one with a `sample:<file>` address, rewritten to the stored address on add. The owner
 * sees what would be added, adds it in one step, and can take it away again; only items that were
 * not edited since are removed. Adding twice adds nothing twice.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { deletePostFromFts, syncPostToFts } from '../content/search-service.js';
import { sanitizeHref } from '../content/tiptap-html.js';

import { menus } from '../../db/schema.js';
export const SAMPLE_CONTENT_FILE = 'sample-content.json';
export const SAMPLE_CONTENT_MAX_BYTES = 2_000_000;
const MAX_POSTS = 200;
const MAX_TERMS = 100;
const MAX_MENUS = 10;
const MAX_MENU_ITEMS = 100;
/** Rendering walks the block tree recursively, so a sample file may not nest (or hold) without bound. */
const MAX_CONTENT_DEPTH = 50;
const MAX_CONTENT_NODES = 20_000;

const slug = z.string().min(1).max(200).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lower-case letters, numbers and dashes');

const SampleTerm = z.object({
  taxonomy: z.enum(['category', 'tag', 'post_tag']),
  name: z.string().min(1).max(200),
  slug,
});

const SampleMedia = z.object({
  /** A picture inside the theme folder, e.g. `sample/hero.jpg`. No `..`, no absolute path, no dot files. */
  file: z.string().min(1).max(300).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/, 'use a plain relative path inside the theme')
    .refine((f) => !f.split('/').some((part) => part === '' || part === '.' || part === '..' || part.startsWith('.')), 'use a plain relative path inside the theme'),
  alt: z.string().max(500).optional(),
  title: z.string().max(300).optional(),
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
  /** A `media` file of the same sample, shown as the post picture. */
  featuredImage: z.string().max(300).optional(),
});

const SampleMenuItem = z.object({
  label: z.string().trim().min(1).max(80),
  /** custom = typed URL; page/post = link to that content by slug (sample or existing). */
  type: z.enum(['custom', 'page', 'post']).default('custom'),
  url: z.string().trim().max(300).default(''),
  /** Slug of the page/post for type page/post. */
  ref: slug.optional(),
  /** Label of the top-level item this one sits under (one submenu level), as in the menu builder. */
  parentLabel: z.string().trim().min(1).max(80).optional(),
}).refine((i) => i.type !== 'custom' || sanitizeHref(i.url) !== '#' || i.url === '#', {
  message: 'Menu links must be http(s), mailto:, tel:, # or a site path.',
}).refine((i) => (i.type === 'custom' ? i.url.length > 0 : Boolean(i.ref)), {
  message: 'Custom links need a URL; page/post links need the slug of the item.',
});

const SampleMenu = z.object({
  name: z.string().trim().min(1).max(80),
  slug,
  location: z.enum(['header', 'footer', 'none']).default('none'),
  items: z.array(SampleMenuItem).max(MAX_MENU_ITEMS).default([]),
});

export const SampleContentSchema = z.object({
  version: z.literal(1),
  terms: z.array(SampleTerm).max(MAX_TERMS).optional(),
  media: z.array(SampleMedia).max(50).optional(),
  posts: z.array(SamplePost).max(MAX_POSTS).optional(),
  menus: z.array(SampleMenu).max(MAX_MENUS).optional(),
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
  const mediaFiles = new Set<string>();
  for (const m of parsed.data.media ?? []) {
    if (mediaFiles.has(m.file)) throw new Error(`The sample content file is not valid (picture "${m.file}" is listed twice).`);
    mediaFiles.add(m.file);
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
    if (p.featuredImage && !mediaFiles.has(p.featuredImage)) {
      throw new Error(`The sample content file is not valid (post "${p.slug}" uses the unknown picture "${p.featuredImage}").`);
    }
  }
  const seenMenus = new Set<string>();
  for (const menu of parsed.data.menus ?? []) {
    if (seenMenus.has(menu.slug)) throw new Error(`The sample content file is not valid (menu "${menu.slug}" is listed twice).`);
    seenMenus.add(menu.slug);
    const labels = new Set<string>();
    for (const item of menu.items) {
      if (item.parentLabel && !labels.has(item.parentLabel)) {
        throw new Error(`The sample content file is not valid (menu "${menu.slug}" item "${item.label}" sits under "${item.parentLabel}", which is not an earlier top-level item).`);
      }
      if (!item.parentLabel) labels.add(item.label);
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
  addMenus: number;
  addMedia: number;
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

interface ManifestMenu {
  id: string;
  /** As added; a menu the owner edited since (name, slug, location or items) stays on removal. */
  name: string;
  slug: string;
  location: string;
  itemsJson: string;
}

interface ManifestMedia {
  id: string;
  file: string;
  alt: string | null;
  title: string | null;
}

interface Manifest {
  posts: Array<{ id: string; updatedAt: string }>;
  terms: ManifestTerm[];
  menus: ManifestMenu[];
  media: ManifestMedia[];
}

const manifestKey = (theme: string) => `sample_content:${theme}`;

async function readManifest(db: MayoDB, theme: string): Promise<Manifest> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, manifestKey(theme))));
  if (!row?.value) return { posts: [], terms: [], menus: [], media: [] };
  try {
    const m = JSON.parse(row.value) as { posts?: Manifest['posts']; terms?: Array<string | ManifestTerm>; media?: ManifestMedia[] };
    const terms = (Array.isArray(m.terms) ? m.terms : [])
      .map((t) => (typeof t === 'string' ? { id: t } : t))
      .filter((t) => t && typeof t.id === 'string');
    const media = (Array.isArray(m.media) ? m.media : []).filter((x) => x && typeof x.id === 'string' && typeof x.file === 'string');
    return { posts: Array.isArray(m.posts) ? m.posts : [], terms, menus: Array.isArray((m as {menus?: Manifest['menus']}).menus) ? (m as {menus: Manifest['menus']}).menus : [], media };
  } catch {
    return { posts: [], terms: [], menus: [], media: [] };
  }
}

async function writeManifest(db: MayoDB, siteSettings: ReturnType<typeof schemaFor>['siteSettings'], theme: string, m: Manifest): Promise<void> {
  const key = manifestKey(theme);
  if (m.posts.length === 0 && m.terms.length === 0 && m.media.length === 0) {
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
  const plan: SamplePlan = { addPages: 0, addPosts: 0, addTerms: 0, addMenus: 0, addMedia: (sample.media ?? []).length, skipped: [] };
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
  for (const menu of sample.menus ?? []) {
    // Never overwrite the owner's menu: same slug, or their menu already in that location.
    const bySlug = await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.slug, menu.slug)));
    const byLocation = menu.location !== 'none'
      ? await execGet(db.select({ id: menus.id }).from(menus).where(eq(menus.location, menu.location)))
      : null;
    if (bySlug || byLocation) plan.skipped.push(`menu:${menu.slug}`);
    else plan.addMenus += 1;
  }
  return plan;
}

/** Adds the content and remembers the new ids. Items that exist already (same type and address) are never touched. */
export async function addSampleContent(
  db: MayoDB,
  theme: string,
  sample: SampleContent,
  actorUserId: string,
  options: { sqlite?: Database.Database; themeDir?: string; uploadsDir?: string } = {}
): Promise<SamplePlan> {
  const { posts, terms, postTerms, siteSettings, mediaAssets } = schemaFor(db);
  const plan = await planSampleContent(db, sample);
  const manifest = await readManifest(db, theme);
  // Pictures first, through the same pipeline as an upload. One already imported by an earlier
  // add (and still in the library) is reused, so adding twice adds nothing twice.
  const mediaByFile = new Map<string, { id: string; url: string }>();
  if ((sample.media ?? []).length > 0) {
    if (!options.themeDir || !options.uploadsDir) {
      throw new Error('This theme sample carries pictures, but the theme folder is not known here.');
    }
    const { processAndStoreMedia, updateMediaMetadata } = await import('../media/media-service.js');
    const { mediaPublicUrl } = await import('../media/storage-provider.js');
    for (const m of sample.media ?? []) {
      const before = manifest.media.find((x) => x.file === m.file);
      const existing = before ? await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, before.id))) : undefined;
      if (existing && !existing.deletedAt) {
        mediaByFile.set(m.file, { id: existing.id, url: mediaPublicUrl(existing.fileName) });
        plan.addMedia -= 1;
        continue;
      }
      const full = resolve(options.themeDir, m.file);
      if (!full.startsWith(resolve(options.themeDir) + sep)) throw new Error(`Sample picture "${m.file}" points outside the theme.`);
      const info = existsSync(full) ? lstatSync(full) : null;
      if (!info?.isFile()) throw new Error(`Sample picture "${m.file}" is missing from the theme.`);
      const asset = await processAndStoreMedia(db, {
        buffer: readFileSync(full),
        originalName: basename(m.file),
        altText: m.alt,
        uploadedBy: actorUserId,
        uploadsDir: options.uploadsDir,
      });
      if (m.title) await updateMediaMetadata(db, asset.id, { title: m.title });
      mediaByFile.set(m.file, { id: asset.id, url: asset.url });
      manifest.media = manifest.media.filter((x) => x.file !== m.file);
      manifest.media.push({ id: asset.id, file: m.file, alt: m.alt ?? null, title: m.title ?? null });
      // Recorded at once: if adding the posts then fails, removal still knows the picture.
      await writeManifest(db, siteSettings, theme, manifest);
    }
  }
  const rewriteSampleRefs = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const hit = value.startsWith('sample:') ? mediaByFile.get(value.slice('sample:'.length)) : undefined;
      return hit ? hit.url : value;
    }
    if (Array.isArray(value)) return value.map(rewriteSampleRefs);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, rewriteSampleRefs(v)]));
    }
    return value;
  };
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
      const contentBlocks = JSON.stringify(rewriteSampleRefs(p.content.content ?? []));
      await execRun(tx.insert(posts).values({
        id,
        postTypeSlug: p.type,
        title: p.title,
        slug: p.slug,
        excerpt: p.excerpt ?? null,
        featuredImageId: p.featuredImage ? (mediaByFile.get(p.featuredImage)?.id ?? null) : null,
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
    for (const menu of sample.menus ?? []) {
      const bySlug = await execGet(tx.select({ id: menus.id }).from(menus).where(eq(menus.slug, menu.slug)));
      const byLocation = menu.location !== 'none'
        ? await execGet(tx.select({ id: menus.id }).from(menus).where(eq(menus.location, menu.location)))
        : null;
      if (bySlug || byLocation) continue; // the owner's menu wins, always
      const items: Array<Record<string, unknown>> = [];
      const idByLabel = new Map<string, string>();
      for (const item of menu.items) {
        const id = randomUUID();
        if (!item.parentLabel) idByLabel.set(item.label, id);
        let refId: string | undefined;
        if (item.type !== 'custom' && item.ref) {
          const target = await execGet(
            tx.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, item.type), eq(posts.slug, item.ref)))
          );
          refId = target?.id;
          // No such page/post (not in the sample, not on the site): link to its address instead,
          // so the menu still works once the owner creates it.
          if (!refId) {
            items.push({ id, label: item.label, type: 'custom', url: `/${item.ref}`, ...(item.parentLabel ? { parentId: idByLabel.get(item.parentLabel) } : {}) });
            continue;
          }
        }
        items.push({
          id,
          label: item.label,
          type: item.type,
          url: item.type === 'custom' ? item.url : '',
          ...(refId ? { refId } : {}),
          ...(item.parentLabel ? { parentId: idByLabel.get(item.parentLabel) } : {}),
        });
      }
      const id = randomUUID();
      const itemsJson = JSON.stringify(items);
      await execRun(tx.insert(menus).values({ id, name: menu.name, slug: menu.slug, location: menu.location, itemsJson, updatedAt: now }));
      manifest.menus.push({ id, name: menu.name, slug: menu.slug, location: menu.location, itemsJson });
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
  const { posts, terms, postTerms, menus, siteSettings } = schemaFor(db);
  const manifest = await readManifest(db, theme);
  const result: SampleRemoval = { removed: 0, kept: 0 };
  const stillThere: Manifest = { posts: [], terms: [], menus: [], media: [] };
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
    for (const item of manifest.menus) {
      const row = await execGet(tx.select().from(menus).where(eq(menus.id, item.id)));
      if (!row) continue;
      const edited = row.name !== item.name || row.slug !== item.slug || row.location !== item.location || row.itemsJson !== item.itemsJson;
      if (edited) {
        stillThere.menus.push(item);
        result.kept += 1;
      } else {
        await execRun(tx.delete(menus).where(eq(menus.id, item.id)));
        result.removed += 1;
      }
    }
    await writeManifest(tx, siteSettings, theme, stillThere);
  });

  // Pictures go to the trash only when nothing uses them any more and their words were not
  // edited; a picture an edited sample post (or the owner's own post) uses stays, and stays
  // in the manifest so a later removal can try again.
  if (manifest.media.length > 0) {
    const { mediaAssets } = schemaFor(db);
    const { trashMediaAsset } = await import('../media/media-service.js');
    for (const item of manifest.media) {
      const row = await execGet(db.select().from(mediaAssets).where(eq(mediaAssets.id, item.id)));
      if (!row || row.deletedAt) continue;
      let storedTitle: string | null = null;
      try { storedTitle = (JSON.parse(row.variantsJson ?? '{}') as { title?: string }).title ?? null; } catch { /* unreadable variants: treat as edited below */ storedTitle = '\u0000'; }
      const edited = (row.altText ?? null) !== item.alt || storedTitle !== item.title;
      if (edited) {
        stillThere.media.push(item);
        result.kept += 1;
        continue;
      }
      try {
        await trashMediaAsset(db, item.id);
        result.removed += 1;
      } catch {
        stillThere.media.push(item); // still used somewhere: it stays
        result.kept += 1;
      }
    }
    await writeManifest(db, siteSettings, theme, stillThere);
  }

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
export async function sampleContentAdded(db: MayoDB, theme: string): Promise<{ posts: number; terms: number; media: number }> {
  const m = await readManifest(db, theme);
  return { posts: m.posts.length, terms: m.terms.length, media: m.media.length };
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
