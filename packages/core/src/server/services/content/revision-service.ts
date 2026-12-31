/**
 * @module services/content/revision-service.ts
 * @description Content Versioning & Revision History engine.
 * Archives snapshots of published posts on edit and supports listing/restoring revisions.
 *
 * Related: TASK-402, architecture/database-design.md
 */

import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { type PostRevisionRow } from '../../db/schema.js';

/** Reads the revisions_per_post setting (0 to 500). Missing or invalid means the default of 50. */
export function parseRevisionsPerPost(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === '') return 50;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 50;
  return Math.min(n, 500);
}

export type BlockDiffStatus = 'unchanged' | 'changed' | 'added' | 'removed';

export interface BlockDiffEntry {
  status: BlockDiffStatus;
  index: number;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/**
 * True when two JSON values serialize identically. Iterative, because comparing with
 * JSON.stringify overflows the stack on stored blocks nested far beyond the validator cap.
 */
function sameJsonValue(a: unknown, b: unknown): boolean {
  type Pair = { x: unknown; y: unknown } | { exit: object };
  const stack: Pair[] = [{ x: a, y: b }];
  const path = new Set<object>();
  const omitted = (v: unknown) => v === undefined || typeof v === 'function' || typeof v === 'symbol';
  while (stack.length > 0) {
    const pair = stack.pop()!;
    if ('exit' in pair) {
      path.delete(pair.exit);
      continue;
    }
    let { x, y } = pair;
    // JSON.stringify writes null for these in arrays and for non-finite numbers.
    if (omitted(x)) x = null;
    if (omitted(y)) y = null;
    if (typeof x === 'number' && !Number.isFinite(x)) x = null;
    if (typeof y === 'number' && !Number.isFinite(y)) y = null;
    if (x === y) continue;
    if (!x || !y || typeof x !== 'object' || typeof y !== 'object') return false;
    if (path.has(x)) return false; // circular: JSON.stringify would have thrown
    if (Array.isArray(x) !== Array.isArray(y)) return false;
    path.add(x);
    stack.push({ exit: x });
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) return false;
      for (let i = x.length - 1; i >= 0; i--) stack.push({ x: x[i], y: y[i] });
    } else {
      const xKeys = Object.keys(x).filter((k) => !omitted((x as Record<string, unknown>)[k]));
      const yKeys = Object.keys(y).filter((k) => !omitted((y as Record<string, unknown>)[k]));
      if (xKeys.length !== yKeys.length || xKeys.some((k, i) => k !== yKeys[i])) return false;
      for (let i = xKeys.length - 1; i >= 0; i--) {
        const key = xKeys[i]!;
        stack.push({ x: (x as Record<string, unknown>)[key], y: (y as Record<string, unknown>)[key] });
      }
    }
  }
  return true;
}

/** Block-by-block comparison of two block lists (matched by id when both have one, else by position). */
export function diffBlocks(a: Array<Record<string, unknown>>, b: Array<Record<string, unknown>>): BlockDiffEntry[] {
  const ids = (list: Array<Record<string, unknown>>) => list.every((x) => typeof x.id === 'string');
  const out: BlockDiffEntry[] = [];
  const same = sameJsonValue;
  if (ids(a) && ids(b) && a.length + b.length > 0) {
    const bById = new Map(b.map((x) => [x.id as string, x]));
    const seen = new Set<string>();
    a.forEach((before, index) => {
      const after = bById.get(before.id as string);
      if (!after) out.push({ status: 'removed', index, before });
      else {
        seen.add(before.id as string);
        out.push({ status: same(before, after) ? 'unchanged' : 'changed', index, before, after });
      }
    });
    b.forEach((after, i) => {
      if (!seen.has(after.id as string)) out.push({ status: 'added', index: a.length + i, after });
    });
    return out;
  }
  const max = Math.max(a.length, b.length);
  for (let index = 0; index < max; index++) {
    const before = a[index];
    const after = b[index];
    if (before && !after) out.push({ status: 'removed', index, before });
    else if (!before && after) out.push({ status: 'added', index, after });
    else out.push({ status: same(before, after) ? 'unchanged' : 'changed', index, before, after });
  }
  return out;
}

/** Reads the per-post revision cap from site settings. */
export async function getRevisionLimit(db: MayoDB): Promise<number> {
  const { siteSettings } = schemaFor(db);
  const row = await execGet(db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'revisions_per_post')));
  return parseRevisionsPerPost(row?.value);
}

export interface RevisionSnapshot {
  excerpt: string | null;
  slug: string;
  featuredImageId: string | null;
  isSticky: boolean;
  seoTitle: string | null;
  seoDescription: string | null;
  ogImage: string | null;
  parentId: string | null;
  locale: string;
  visibility: string;
  termIds: string[];
  customFields: Array<{ fieldDefinitionId: string; fieldValue: string | null }>;
}

export interface ParsedRevisionContent {
  blocks: Array<Record<string, unknown>>;
  snapshot: RevisionSnapshot | null;
}

/**
 * Revision rows written before full snapshots hold a plain blocks array in
 * `content_blocks`; newer rows hold `{ mayoRevision: 2, blocks, snapshot }`
 * in the same column, so no migration is needed and old rows stay readable.
 */
export function parseRevisionContent(raw: string): ParsedRevisionContent {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return { blocks: parsed as Array<Record<string, unknown>>, snapshot: null };
    if (parsed && typeof parsed === 'object' && (parsed as { mayoRevision?: unknown }).mayoRevision === 2) {
      const env = parsed as { blocks?: unknown; snapshot?: RevisionSnapshot };
      return {
        blocks: Array.isArray(env.blocks) ? (env.blocks as Array<Record<string, unknown>>) : [],
        snapshot: env.snapshot ?? null,
      };
    }
  } catch { /* fall through */ }
  return { blocks: [], snapshot: null };
}

export interface PostRevisionSummary {
  id: string;
  postId: string;
  title: string;
  contentBlocks: Array<Record<string, unknown>>;
  snapshot: RevisionSnapshot | null;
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
  const { postRevisions, posts, postTerms, postCustomFields } = schemaFor(db);
  const id = randomUUID();
  const nowIso = new Date().toISOString();

  // Full snapshot (task 57): read the post as it is now, before the caller
  // overwrites it, so restore can bring back excerpt/SEO/terms/custom fields.
  let stored = params.contentBlocksJson;
  const row = await execGet(db.select().from(posts).where(eq(posts.id, params.postId)));
  if (row) {
    const termRows = await execAll(db.select({ termId: postTerms.termId }).from(postTerms).where(eq(postTerms.postId, params.postId)));
    const fieldRows = await execAll(
      db.select({ fieldDefinitionId: postCustomFields.fieldDefinitionId, fieldValue: postCustomFields.fieldValue })
        .from(postCustomFields).where(eq(postCustomFields.postId, params.postId))
    );
    const snapshot: RevisionSnapshot = {
      excerpt: row.excerpt ?? null,
      slug: row.slug,
      featuredImageId: row.featuredImageId ?? null,
      isSticky: Boolean(row.isSticky),
      seoTitle: row.seoTitle ?? null,
      seoDescription: row.seoDescription ?? null,
      ogImage: row.ogImage ?? null,
      parentId: row.parentId ?? null,
      locale: row.locale,
      visibility: row.visibility,
      termIds: termRows.map((t) => t.termId),
      customFields: fieldRows.map((f) => ({ fieldDefinitionId: f.fieldDefinitionId, fieldValue: f.fieldValue ?? null })),
    };
    let blocks: unknown = [];
    try { blocks = JSON.parse(params.contentBlocksJson); } catch { blocks = []; }
    stored = JSON.stringify({ mayoRevision: 2, blocks: Array.isArray(blocks) ? blocks : [], snapshot });
  }

  await execRun(
    db.insert(postRevisions).values({
      id,
      postId: params.postId,
      authorId: params.authorId,
      title: params.title,
      contentBlocks: stored,
      createdAt: nowIso,
    })
  );

  const created = (await execGet(db.select().from(postRevisions).where(eq(postRevisions.id, id))))!;
  await pruneOldRevisions(db, params.postId, await getRevisionLimit(db));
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

export async function countPostRevisions(db: MayoDB, postId: string): Promise<number> {
  const { postRevisions, users } = schemaFor(db);
  const row = await execGet(
    db
      .select({ n: count() })
      .from(postRevisions)
      .innerJoin(users, eq(postRevisions.authorId, users.id))
      .where(eq(postRevisions.postId, postId))
  );
  return Number(row?.n ?? 0);
}

/**
 * Lists archived revisions for a given post, newest first. Without options it
 * returns every revision (internal callers); the route pages it.
 */
export async function listPostRevisions(
  db: MayoDB,
  postId: string,
  options: { limit?: number; offset?: number } = {}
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
      .orderBy(desc(postRevisions.createdAt), desc(postRevisions.id))
      .limit(options.limit ?? 100000)
      .offset(options.offset ?? 0)
  );

  return rows.map((r) => ({
    id: r.id,
    postId: r.postId,
    title: r.title,
    contentBlocks: parseRevisionContent(r.contentBlocks).blocks,
    snapshot: parseRevisionContent(r.contentBlocks).snapshot,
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

/** Deletes one revision of a post. False when it does not exist there. */
export async function deletePostRevision(db: MayoDB, postId: string, revisionId: string): Promise<boolean> {
  const { postRevisions } = schemaFor(db);
  const existing = await getPostRevision(db, postId, revisionId);
  if (!existing) return false;
  await execRun(db.delete(postRevisions).where(and(eq(postRevisions.id, revisionId), eq(postRevisions.postId, postId))));
  return true;
}
