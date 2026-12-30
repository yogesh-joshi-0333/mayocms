/**
 * @module services/content/admin-search.ts
 * @description Global search behind the admin command palette (Ctrl/Cmd+K): Content, Users and
 * Media groups, each filtered here on the server by what the signed-in user may read. The
 * client only adds the Screens group (from the menu it already shows) and never decides who
 * may see a group, so a tampered client cannot widen the results.
 */

import { and, asc, desc, eq, ne, or, sql } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll } from '../../db/async-adapter.js';
import { can, type PolicyActor } from '../auth/policy.js';

/** Most results shown per group in the palette. */
export const ADMIN_SEARCH_GROUP_LIMIT = 8;

export interface AdminSearchItem {
  id: string;
  title: string;
  subtitle: string;
  /** Admin address the palette opens for this item. */
  path: string;
}

export interface AdminSearchGroup {
  id: 'content' | 'users' | 'media';
  label: string;
  items: AdminSearchItem[];
}

export interface AdminSearchActor extends PolicyActor {
  id: string;
}

/**
 * Search Content, Users and Media for `query` (already trimmed, at most 100 characters).
 * A group the actor may not read is left out entirely, not returned empty: a contributor's
 * answer has no Users group at all. An empty query returns the allowed groups with no items.
 */
export async function adminSearch(db: MayoDB, actor: AdminSearchActor, query: string): Promise<AdminSearchGroup[]> {
  const { posts, users, mediaAssets, customPostTypes } = schemaFor(db);
  // "!" escapes LIKE wildcards the same way on SQLite, PostgreSQL and MySQL, so a search for
  // "100%" or "a_b" matches those characters literally instead of everything.
  const pattern = `%${query.toLowerCase().replace(/[!%_]/g, '!$&')}%`;

  // Content mirrors who may read a post in the admin: editors (posts:edit-others) read every
  // post; authors and contributors read published posts plus their own; the trash is left out.
  // Someone who can neither create nor update content gets no Content group.
  const mayReadAllContent = can(actor, 'posts:edit-others');
  const mayReadOwnContent = can(actor, 'posts:create') || can(actor, 'posts:update');
  const contentGroup = async (): Promise<AdminSearchGroup | null> => {
    if (!mayReadAllContent && !mayReadOwnContent) return null;
    if (!query) return { id: 'content', label: 'Content', items: [] };
    const visible = mayReadAllContent
      ? ne(posts.status, 'trash')
      : and(ne(posts.status, 'trash'), or(eq(posts.status, 'published'), eq(posts.authorId, actor.id)));
    const rows = await execAll(
      db
        .select({
          id: posts.id,
          title: posts.title,
          status: posts.status,
          postTypeSlug: posts.postTypeSlug,
          singularName: customPostTypes.singularName,
        })
        .from(posts)
        .innerJoin(customPostTypes, eq(posts.postTypeSlug, customPostTypes.slug))
        .where(
          and(
            visible,
            or(...[posts.title, posts.slug].map((column) => sql`lower(${column}) like ${pattern} escape '!'`))
          )
        )
        .orderBy(desc(posts.updatedAt), asc(posts.id))
        .limit(ADMIN_SEARCH_GROUP_LIMIT)
    );
    return {
      id: 'content',
      label: 'Content',
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: `${row.singularName} · ${row.status}`,
        path: `/admin/content/${row.postTypeSlug}/edit/${row.id}`,
      })),
    };
  };

  // Users are visible only with users:manage, the same permission as the Users screen and list.
  const usersGroup = async (): Promise<AdminSearchGroup | null> => {
    if (!can(actor, 'users:manage')) return null;
    if (!query) return { id: 'users', label: 'Users', items: [] };
    const rows = await execAll(
      db
        .select({ id: users.id, username: users.username, email: users.email, displayName: users.displayName, roleId: users.roleId, status: users.status })
        .from(users)
        .where(or(...[users.username, users.email, users.displayName].map((column) => sql`lower(${column}) like ${pattern} escape '!'`)))
        .orderBy(asc(users.displayName), asc(users.id))
        .limit(ADMIN_SEARCH_GROUP_LIMIT)
    );
    return {
      id: 'users',
      label: 'Users',
      items: rows.map((row) => ({
        id: row.id,
        title: row.displayName,
        subtitle: row.status === 'active' ? `${row.email} · ${row.roleId}` : `${row.email} · ${row.roleId} · ${row.status}`,
        path: `/admin/users?search=${encodeURIComponent(row.username)}`,
      })),
    };
  };

  // Media follows the media list: anyone who may read posts may list the library.
  const mediaGroup = async (): Promise<AdminSearchGroup | null> => {
    if (!can(actor, 'posts:read')) return null;
    if (!query) return { id: 'media', label: 'Media', items: [] };
    const rows = await execAll(
      db
        .select({ id: mediaAssets.id, originalName: mediaAssets.originalName, mimeType: mediaAssets.mimeType, altText: mediaAssets.altText })
        .from(mediaAssets)
        .where(
          and(
            sql`${mediaAssets.deletedAt} IS NULL`,
            or(
            ...[mediaAssets.originalName, mediaAssets.fileName, mediaAssets.altText].map(
              (column) => sql`lower(${column}) like ${pattern} escape '!'`
            )
            )
          )
        )
        .orderBy(desc(mediaAssets.createdAt), asc(mediaAssets.id))
        .limit(ADMIN_SEARCH_GROUP_LIMIT)
    );
    return {
      id: 'media',
      label: 'Media',
      items: rows.map((row) => ({
        id: row.id,
        title: row.originalName,
        subtitle: row.altText ? `${row.mimeType} · ${row.altText}` : row.mimeType,
        path: `/admin/media?search=${encodeURIComponent(row.originalName)}`,
      })),
    };
  };

  const groups = await Promise.all([contentGroup(), usersGroup(), mediaGroup()]);
  return groups.filter((g): g is AdminSearchGroup => g !== null);
}
