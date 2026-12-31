/**
 * @module services/content/wp-alias.ts
 * @description WordPress plain-permalink addresses a migrated site's old links still carry:
 * `/?cat=<slug>`, `/?tag=<slug>`, `/?author=<username>`, `/?post_type=<type>`,
 * `/?name=<post-slug>` and `/?pagename=<page-slug>`. Each answers one 301 to the canonical
 * Mayo address. Only the slug forms are honoured — a numeric WordPress id names nothing in
 * Mayo, so it is never guessed at. A post/page alias only redirects when that content is
 * published and public, so a draft or members-only slug is not confirmed to exist.
 */

import { and, eq, ne } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { postPublicPath } from './redirect-service.js';

export type WpAliasKind = 'category' | 'tag' | 'author' | 'postType' | 'name' | 'pagename';

export interface WpAlias {
  kind: WpAliasKind;
  value: string;
}

const SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const USERNAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;

/** The alias a home-page query carries, or null. A single post/page beats an archive. */
export function wpAliasFromQuery(params: URLSearchParams): WpAlias | null {
  const candidates: Array<[string, WpAliasKind, RegExp]> = [
    ['name', 'name', SLUG],
    ['pagename', 'pagename', SLUG],
    ['cat', 'category', SLUG],
    ['tag', 'tag', SLUG],
    ['author', 'author', USERNAME],
    ['post_type', 'postType', SLUG],
  ];
  for (const [param, kind, shape] of candidates) {
    const raw = params.get(param);
    if (raw === null) continue;
    const value = raw.trim().toLowerCase();
    // A purely numeric value is a WordPress database id, not a Mayo slug.
    if (!shape.test(value) || /^\d+$/.test(value)) return null;
    return { kind, value };
  }
  return null;
}

/** Canonical path for the aliases that need no lookup; null for the ones that do. */
export function wpAliasPath(alias: WpAlias): string | null {
  switch (alias.kind) {
    case 'category':
      return `/category/${encodeURIComponent(alias.value)}`;
    case 'tag':
      return `/tag/${encodeURIComponent(alias.value)}`;
    case 'author':
      return `/author/${encodeURIComponent(alias.value)}`;
    default:
      return null;
  }
}

/**
 * The canonical path an alias redirects to, or null when there is nothing public at the
 * other end (the home page then answers as usual). Archive aliases redirect even when the
 * archive is empty — the archive address itself answers 404, exactly as a direct visit.
 */
export async function resolveWpAliasTarget(db: MayoDB, alias: WpAlias): Promise<string | null> {
  const direct = wpAliasPath(alias);
  if (direct) return direct;
  const { posts, customPostTypes } = schemaFor(db);
  if (alias.kind === 'postType') {
    if (alias.value === 'post') return '/';
    if (alias.value === 'page') return null;
    const type = await execGet(
      db
        .select({ slug: customPostTypes.slug, hasArchive: customPostTypes.hasArchive })
        .from(customPostTypes)
        .where(eq(customPostTypes.slug, alias.value))
    );
    return type?.hasArchive ? `/${encodeURIComponent(type.slug)}` : null;
  }
  const row = await execGet(
    db
      .select({ slug: posts.slug, postTypeSlug: posts.postTypeSlug })
      .from(posts)
      .where(
        and(
          eq(posts.slug, alias.value),
          eq(posts.status, 'published'),
          eq(posts.visibility, 'public'),
          alias.kind === 'pagename' ? eq(posts.postTypeSlug, 'page') : ne(posts.postTypeSlug, 'page')
        )
      )
  );
  return row ? postPublicPath(row.postTypeSlug, row.slug) : null;
}
