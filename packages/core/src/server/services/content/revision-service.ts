/**
 * @module services/content/revision-service.ts
 * @description Content Versioning & Revision History engine.
 * Archives snapshots of published posts on edit and supports listing/restoring revisions.
 *
 * Related: TASK-402, architecture/database-design.md
 */

import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { type PostRevisionRow } from '../../db/schema.js';

export interface PostRevisionSummary {
  id: string;
  postId: string;
  title: string;
  contentBlocks: Array<Record<string, unknown>>;
  author: {
    id: string;
    displayName: string;
  };
  createdAt: string;
}

/** Older revisions of a post beyond this many are removed, so a much-edited post cannot grow the database without limit. */
export const MAX_REVISIONS_PER_POST = 50;

/**
 * Archives a snapshot of a post's title and contentBlocks into post_revisions.
 */
export async function archivePostRevision(
  db: MayoDB,
  params: {
    postId: string;
    authorId: string;
    title: string;
    contentBlocksJson: string;
  }
): Promise<PostRevisionRow> {
  const { postRevisions } = schemaFor(db);
  const id = randomUUID();
  const nowIso = new Date().toISOString();

  await execRun(
    db.insert(postRevisions).values({
      id,
      postId: params.postId,
      authorId: params.authorId,
      title: params.title,
      contentBlocks: params.contentBlocksJson,
      createdAt: nowIso,
    })
  );

  const created = (await execGet(db.select().from(postRevisions).where(eq(postRevisions.id, id))))!;
  await pruneOldRevisions(db, params.postId);
  return created;
}

/** Keeps the newest MAX_REVISIONS_PER_POST revisions of a post and deletes the rest. */
export async function pruneOldRevisions(db: MayoDB, postId: string, keep: number = MAX_REVISIONS_PER_POST): Promise<number> {
  const { postRevisions } = schemaFor(db);
  const rows = await execAll(
    db
      .select({ id: postRevisions.id })
      .from(postRevisions)
      .where(eq(postRevisions.postId, postId))
      .orderBy(desc(postRevisions.createdAt), desc(postRevisions.id))
  );
  const stale = rows.slice(keep).map((r) => r.id);
  if (stale.length === 0) return 0;
  await execRun(db.delete(postRevisions).where(inArray(postRevisions.id, stale)));
  return stale.length;
}

/**
 * Lists all archived revisions for a given post, newest first.
 */
export async function listPostRevisions(
  db: MayoDB,
  postId: string
): Promise<PostRevisionSummary[]> {
  const { postRevisions, users } = schemaFor(db);
  const rows = await execAll(
    db
      .select({
        id: postRevisions.id,
        postId: postRevisions.postId,
        title: postRevisions.title,
        contentBlocks: postRevisions.contentBlocks,
        createdAt: postRevisions.createdAt,
        authorId: users.id,
        authorName: users.displayName,
      })
      .from(postRevisions)
      .innerJoin(users, eq(postRevisions.authorId, users.id))
      .where(eq(postRevisions.postId, postId))
      .orderBy(desc(postRevisions.createdAt))
  );

  return rows.map((r) => ({
    id: r.id,
    postId: r.postId,
    title: r.title,
    contentBlocks: JSON.parse(r.contentBlocks) as Array<Record<string, unknown>>,
    author: {
      id: r.authorId,
      displayName: r.authorName,
    },
    createdAt: r.createdAt,
  }));
}

/**
 * Retrieves a specific revision for restoration.
 */
export async function getPostRevision(
  db: MayoDB,
  postId: string,
  revisionId: string
): Promise<PostRevisionRow | null> {
  const { postRevisions } = schemaFor(db);
  return (
    (await execGet(
      db
        .select()
        .from(postRevisions)
        .where(and(eq(postRevisions.id, revisionId), eq(postRevisions.postId, postId)))
    )) ?? null
  );
}
