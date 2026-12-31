/**
 * @module services/cache/post-cache.ts
 * @description Targeted page-cache purge for one post edit (task 121/122): drops the copies an
 * edit can actually change — the post itself (old and new address), home, its type archive,
 * its category/tag/author archives, every feed and the sitemap — instead of clearing the
 * whole cache on every save. A post linked from a menu changes the navigation on every page,
 * so that case still clears everything, as does a post that can no longer be found.
 */

import { eq, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet } from '../../db/async-adapter.js';
import { postPublicPath } from '../content/redirect-service.js';
import { publicRouteCache } from './route-cache.js';

export interface PostEditCacheInput {
  postTypeSlug: string;
  slug: string;
  /** The address before a slug change, when there was one. */
  oldSlug?: string | null;
  authorUsername?: string | null;
  terms?: Array<{ taxonomy: string; slug: string }>;
  /** Public paths of translations, whose hreflang/canonical set names this post. */
  translationPaths?: string[];
}

/** Every cached copy one post edit can change, de-duplicated. Pure; see module note. */
export function postEditCachePaths(input: PostEditCacheInput): string[] {
  const paths = new Set<string>(['/', 'xml:feed:', 'xml:sitemap:']);
  paths.add(postPublicPath(input.postTypeSlug, input.slug));
  if (input.oldSlug && input.oldSlug !== input.slug) {
    paths.add(postPublicPath(input.postTypeSlug, input.oldSlug));
  }
  // Pages have no archive; every other type's list page shows this post.
  if (input.postTypeSlug !== 'page') paths.add(`/${input.postTypeSlug}`);
  for (const term of input.terms ?? []) {
    if (term.taxonomy === 'category') paths.add(`/category/${encodeURIComponent(term.slug)}`);
    else if (term.taxonomy === 'post_tag') paths.add(`/tag/${encodeURIComponent(term.slug)}`);
  }
  if (input.authorUsername) paths.add(`/author/${encodeURIComponent(input.authorUsername)}`);
  for (const path of input.translationPaths ?? []) paths.add(path);
  return [...paths];
}

type Db = MayoDB;

/**
 * The cache paths of a post as it stands now, or null when the post is gone.
 * Callers capture this before an edit that moves terms/slug/author and pass the
 * result as `extraPaths` after, so the old archives are dropped too.
 */
export async function postCachePathsFor(db: Db, postId: string): Promise<string[] | null> {
  const { posts, postTerms, terms, users } = schemaFor(db);
  const post = await execGet(
    db
      .select({
        slug: posts.slug,
        postTypeSlug: posts.postTypeSlug,
        authorId: posts.authorId,
        translationGroupId: posts.translationGroupId,
      })
      .from(posts)
      .where(eq(posts.id, postId))
  );
  if (!post) return null;
  const [author, termRows, translations] = await Promise.all([
    execGet(db.select({ username: users.username }).from(users).where(eq(users.id, post.authorId))),
    execAll(
      db
        .select({ taxonomy: terms.taxonomySlug, slug: terms.slug, parentId: terms.parentId })
        .from(postTerms)
        .innerJoin(terms, eq(postTerms.termId, terms.id))
        .where(eq(postTerms.postId, postId))
    ),
    post.translationGroupId
      ? execAll(
          db
            .select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug })
            .from(posts)
            .where(eq(posts.translationGroupId, post.translationGroupId))
        )
      : Promise.resolve([] as Array<{ slug: string; postTypeSlug: string }>),
  ]);
  // The pages of the parent categories list this post too.
  const seen = new Set<string>();
  let parents = termRows.flatMap((t) => t.parentId ?? []);
  while ((parents = parents.filter((id) => !seen.has(id))).length > 0) {
    for (const id of parents) seen.add(id);
    const rows = await execAll(
      db.select({ taxonomy: terms.taxonomySlug, slug: terms.slug, parentId: terms.parentId }).from(terms).where(inArray(terms.id, parents))
    );
    termRows.push(...rows);
    parents = rows.flatMap((t) => t.parentId ?? []);
  }
  return postEditCachePaths({
    postTypeSlug: post.postTypeSlug,
    slug: post.slug,
    authorUsername: author?.username ?? null,
    terms: termRows,
    translationPaths: translations.map((t) => postPublicPath(t.postTypeSlug, t.slug)),
  });
}

/** True when a menu links to any of `paths`: the navigation then changes on every page. */
async function linkedFromMenu(db: Db, paths: readonly string[]): Promise<boolean> {
  const { menus } = schemaFor(db);
  const rows = await execAll(db.select({ itemsJson: menus.itemsJson }).from(menus));
  const wanted = new Set(paths.filter((p) => p.startsWith('/')));
  for (const row of rows) {
    let items: unknown;
    try {
      items = JSON.parse(row.itemsJson);
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;
    for (const item of items as Array<{ url?: unknown; children?: unknown }>) {
      const urls = [item?.url, ...(Array.isArray(item?.children) ? (item.children as Array<{ url?: unknown }>).map((c) => c?.url) : [])];
      for (const url of urls) {
        if (typeof url !== 'string') continue;
        const path = url.split(/[?#]/)[0]!.replace(/\/+$/, '') || '/';
        if (wanted.has(path)) return true;
      }
    }
  }
  return false;
}

/** The post's own public addresses (itself + translations): the ones a menu can link to. */
async function postOwnPathsFor(db: Db, postId: string): Promise<string[] | null> {
  const { posts } = schemaFor(db);
  const post = await execGet(
    db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug, translationGroupId: posts.translationGroupId }).from(posts).where(eq(posts.id, postId))
  );
  if (!post) return null;
  const own = [postPublicPath(post.postTypeSlug, post.slug)];
  if (post.translationGroupId) {
    const rows = await execAll(
      db.select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug }).from(posts).where(eq(posts.translationGroupId, post.translationGroupId))
    );
    for (const row of rows) own.push(postPublicPath(row.postTypeSlug, row.slug));
  }
  return own;
}

/**
 * Drops the cached copies one post edit can change. Falls back to clearing everything
 * when the post is gone or a menu links to the post itself (its label then changes in the
 * navigation on every page; a menu link home or to an archive does not count, those copies
 * are dropped by path anyway). Returns copies dropped here (-1 when everything was cleared).
 */
export async function invalidatePostEdit(db: Db, postId: string, extraPaths: readonly string[] = []): Promise<number> {
  const current = await postCachePathsFor(db, postId);
  const own = await postOwnPathsFor(db, postId);
  if (!current || !own) {
    publicRouteCache.invalidateAll();
    return -1;
  }
  const paths = [...new Set([...current, ...extraPaths])];
  if (await linkedFromMenu(db, own)) {
    publicRouteCache.invalidateAll();
    return -1;
  }
  return publicRouteCache.invalidatePaths(paths);
}

/** Drops captured paths (a post about to be deleted); a menu link to any of them clears all. */
export async function invalidatePostPaths(db: Db, paths: readonly string[], ownPaths: readonly string[] = []): Promise<void> {
  if (paths.length === 0) return;
  if (ownPaths.length > 0 && (await linkedFromMenu(db, ownPaths))) {
    publicRouteCache.invalidateAll();
    return;
  }
  publicRouteCache.invalidatePaths([...new Set(paths)]);
}

/** Targeted purge for several posts at once (translation linking); one missing post clears all. */
export async function invalidatePostEdits(db: Db, postIds: readonly string[]): Promise<void> {
  const all: string[] = [];
  const own: string[] = [];
  for (const id of postIds) {
    const paths = await postCachePathsFor(db, id);
    const ownPaths = await postOwnPathsFor(db, id);
    if (!paths || !ownPaths) {
      publicRouteCache.invalidateAll();
      return;
    }
    all.push(...paths);
    own.push(...ownPaths);
  }
  if (await linkedFromMenu(db, own)) {
    publicRouteCache.invalidateAll();
    return;
  }
  publicRouteCache.invalidatePaths([...new Set(all)]);
}
