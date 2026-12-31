/**
 * @module services/content/identity-discovery.ts
 * @description The database half of the public discovery documents: which authors
 * WebFinger may name, and the counts NodeInfo reports. An author is discoverable
 * only while active with at least one public, published, already-live post — the
 * same rule the author feed uses — so suspended, pending and post-less accounts
 * stay unlisted and usernames cannot be probed.
 */

import { join } from 'node:path';
import { and, count, eq, gt, lte, sql } from 'drizzle-orm';
import { getDatabase, schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { getSiteDir } from '../../config/paths.js';

function db() {
  return getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db')).db;
}

export interface DiscoverableAuthor {
  username: string;
  avatarUrl: string | null;
}

/** The author WebFinger may describe, or null (unknown, not active, or nothing public yet). */
export async function discoverableAuthor(username: string): Promise<DiscoverableAuthor | null> {
  const database = db();
  const { posts, users } = schemaFor(database);
  const user = await execGet(
    database
      .select({ id: users.id, username: users.username, avatarUrl: users.avatarUrl })
      .from(users)
      .where(and(eq(users.username, username), eq(users.status, 'active')))
  );
  if (!user) return null;
  const live = await execGet(
    database
      .select({ n: count() })
      .from(posts)
      .where(
        and(
          eq(posts.authorId, user.id),
          eq(posts.postTypeSlug, 'post'),
          eq(posts.status, 'published'),
          eq(posts.visibility, 'public'),
          lte(posts.publishedAt, new Date().toISOString())
        )
      )
  );
  return Number(live?.n ?? 0) > 0 ? { username: user.username, avatarUrl: user.avatarUrl } : null;
}

export interface NodeInfoUsage {
  users: { total: number; activeHalfyear: number; activeMonth: number };
  localPosts: number;
  localComments: number;
}

/**
 * NodeInfo usage counts: active accounts, accounts seen signed in within 30 / 180
 * days (session last-seen), public live posts and approved comments. Counts only —
 * no names, addresses or per-user data.
 */
export async function nodeInfoUsage(): Promise<NodeInfoUsage> {
  const database = db();
  const { comments, posts, sessions, users } = schemaFor(database);
  const now = Date.now();
  const since = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const [total, activeMonth, activeHalfyear, localPosts, localComments] = await Promise.all([
    execGet(database.select({ n: count() }).from(users).where(eq(users.status, 'active'))),
    execGet(
      database
        .select({ n: sql<number>`count(distinct ${sessions.userId})` })
        .from(sessions)
        .where(gt(sessions.lastSeenAt, since(30)))
    ),
    execGet(
      database
        .select({ n: sql<number>`count(distinct ${sessions.userId})` })
        .from(sessions)
        .where(gt(sessions.lastSeenAt, since(180)))
    ),
    execGet(
      database
        .select({ n: count() })
        .from(posts)
        .where(
          and(
            eq(posts.postTypeSlug, 'post'),
            eq(posts.status, 'published'),
            eq(posts.visibility, 'public'),
            lte(posts.publishedAt, new Date(now).toISOString())
          )
        )
    ),
    execGet(database.select({ n: count() }).from(comments).where(eq(comments.status, 'approved'))),
  ]);
  return {
    users: {
      total: Number(total?.n ?? 0),
      activeHalfyear: Number(activeHalfyear?.n ?? 0),
      activeMonth: Number(activeMonth?.n ?? 0),
    },
    localPosts: Number(localPosts?.n ?? 0),
    localComments: Number(localComments?.n ?? 0),
  };
}
