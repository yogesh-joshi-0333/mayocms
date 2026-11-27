/**
 * @module services/content/revision-service.ts
 * @description Content Versioning & Revision History engine.
 * Archives snapshots of published posts on edit and supports listing/restoring revisions.
 *
 * Related: TASK-402, architecture/database-design.md
 */

import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { AstroPressDB } from '../../db/client.js';
import { postRevisions, users, type PostRevisionRow } from '../../db/schema.js';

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

/**
 * Archives a snapshot of a post's title and contentBlocks into post_revisions.
 */
export function archivePostRevision(
  db: AstroPressDB,
  params: {
    postId: string;
    authorId: string;
    title: string;
    contentBlocksJson: string;
  }
): PostRevisionRow {
  const id = randomUUID();
  const nowIso = new Date().toISOString();

  db.insert(postRevisions)
    .values({
      id,
      postId: params.postId,
      authorId: params.authorId,
      title: params.title,
      contentBlocks: params.contentBlocksJson,
      createdAt: nowIso,
    })
    .run();

  return db.select().from(postRevisions).where(eq(postRevisions.id, id)).get()!;
}

/**
 * Lists all archived revisions for a given post, newest first.
 */
export function listPostRevisions(
  db: AstroPressDB,
  postId: string
): PostRevisionSummary[] {
  const rows = db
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
    .all();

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
export function getPostRevision(
  db: AstroPressDB,
  postId: string,
  revisionId: string
): PostRevisionRow | null {
  return (
    db
      .select()
      .from(postRevisions)
      .where(and(eq(postRevisions.id, revisionId), eq(postRevisions.postId, postId)))
      .get() ?? null
  );
}
