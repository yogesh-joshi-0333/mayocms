/**
 * @module services/plugins/plugin-posts.ts
 * @description `ctx.posts.create` (permission `posts:write`): a draft post, saved like any other write.
 */

import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { syncPostToFts } from '../content/search-service.js';
import { pluginEngine } from './plugin-engine.js';

/** The signed-in visitor whose request the plugin is handling, else the oldest super-admin. */
async function authorFor(db: MayoDB, userId?: string): Promise<string> {
  const { users } = schemaFor(db);
  if (userId) {
    // The signed-in user may have been deleted mid-request; name that plainly
    // instead of failing the insert with a foreign-key error.
    const found = await execGet(db.select({ id: users.id }).from(users).where(eq(users.id, userId)));
    if (!found) throw new Error('The signed-in user no longer exists, so the draft has no author.');
    return userId;
  }
  const [owner] = await execAll(db.select({ id: users.id }).from(users).where(eq(users.roleId, 'super-admin')).orderBy(asc(users.createdAt)).limit(1));
  if (!owner) throw new Error('There is no user to own the post.');
  return owner.id;
}

async function freeSlug(db: MayoDB, title: string): Promise<string> {
  const { posts } = schemaFor(db);
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 110) || `item-${Date.now()}`;
  for (let n = 1; n <= 1000; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!(await execGet(db.select({ id: posts.id }).from(posts).where(and(eq(posts.postTypeSlug, 'post'), eq(posts.slug, slug)))))) return slug;
  }
  throw new Error('Could not find a free slug for the draft title.');
}

/** `hook`: the action the plugin was handling. Its own save hooks must not fire from inside them. */
export async function createPluginPost(db: MayoDB, rawTitle: string, userId: string | undefined, hook?: string) {
  if (typeof rawTitle !== 'string') throw new Error('title is required');
  const title = rawTitle.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, 300).trim();
  if (!title) throw new Error('title is required');
  const { posts } = schemaFor(db);
  const id = randomUUID();
  const nowIso = new Date().toISOString();
  const row = {
    id,
    postTypeSlug: 'post',
    title,
    slug: await freeSlug(db, title),
    excerpt: null,
    contentBlocks: '[]',
    authorId: await authorFor(db, userId),
    status: 'draft' as const,
    visibility: 'public' as const,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await execRun(db.insert(posts).values(row));
  const connection = getDatabase(process.env.DATABASE_PATH);
  if (connection.dialect === 'sqlite') syncPostToFts(connection.sqlite!, row);
  publicRouteCache.invalidateAll();
  if (!(hook?.startsWith('save_post') || hook === 'transition_post_status')) {
    void pluginEngine.hooks.emit('save_post', { postId: id, postTypeSlug: 'post', title, status: 'draft', isNew: true, actorId: null, source: 'plugin' });
    void pluginEngine.hooks.emit('transition_post_status', { postId: id, postTypeSlug: 'post', oldStatus: null, newStatus: 'draft', actorId: null, source: 'plugin' });
  }
  return { id, title, status: 'draft' as const };
}
