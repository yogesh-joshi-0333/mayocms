/**
 * @module services/http/idempotency.ts
 * @description Stored answers for `Idempotency-Key` API writes (task 141).
 *
 * A client that sends the same key again — a retry after a lost answer —
 * gets the first answer back instead of running the write twice. Records
 * are scoped to the actor (the middleware only applies this to signed-in
 * requests), the key itself is stored only as a hash, and a record lives
 * for 24 hours. The same key with a different request is a mismatch, a
 * second copy while the first still runs is in progress, and a failed or
 * abandoned attempt frees the key for a real retry.
 */

import { createHash } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** An in-progress record older than this belonged to a request that never finished; it frees the key. */
export const IDEMPOTENCY_STALE_MS = 5 * 60 * 1000;
/** Answers larger than this are not stored (the write still happens; a retry runs it again). */
export const MAX_IDEMPOTENCY_RESPONSE_BYTES = 256 * 1024;

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;

export function isValidIdempotencyKey(key: unknown): key is string {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** JSON with object keys sorted at every level, so field order alone never makes a retry a mismatch. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export interface IdempotentRequestInput {
  /** Who is asking, e.g. `user:<id>`; the same key under another scope is a different record. */
  scope: string;
  key: string;
  method: string;
  /** Path including any query string. */
  path: string;
  body: unknown;
  /**
   * The caller's `If-Match` precondition, when sent. It is part of the
   * request identity: the same key and body under a different precondition
   * is a different request (422), never a replay that skips the guard.
   */
  ifMatch?: string;
}

export type BeginIdempotentResult =
  | { kind: 'new'; id: string }
  | { kind: 'replay'; status: number; body: string; contentType: string | null }
  | { kind: 'in_progress' }
  | { kind: 'mismatch' };

/**
 * Claims the key for this request, or reports the stored answer / the
 * in-progress copy / a mismatched reuse. The insert decides a concurrent
 * race: the loser reads the winner's record back.
 */
export async function beginIdempotentRequest(
  db: MayoDB,
  input: IdempotentRequestInput,
  nowMs: number = Date.now()
): Promise<BeginIdempotentResult> {
  const { idempotencyKeys } = schemaFor(db);
  const id = sha256(`${input.scope}\n${input.key}`);
  const requestHash = sha256(`${input.method}\n${input.path}\n${input.ifMatch ?? ''}\n${canonicalJson(input.body ?? null)}`);
  const nowIso = new Date(nowMs).toISOString();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = await execGet(db.select().from(idempotencyKeys).where(eq(idempotencyKeys.id, id)));
    if (existing) {
      const expired = Date.parse(existing.expiresAt) <= nowMs;
      const staleInProgress =
        existing.status === 'in_progress' && Date.parse(existing.createdAt) <= nowMs - IDEMPOTENCY_STALE_MS;
      if (expired || staleInProgress) {
        // Only the exact record we read may be cleared, so a fresh claim is never deleted.
        await execRun(
          db
            .delete(idempotencyKeys)
            .where(and(eq(idempotencyKeys.id, id), eq(idempotencyKeys.createdAt, existing.createdAt)))
        );
        continue;
      }
      if (existing.requestHash !== requestHash) return { kind: 'mismatch' };
      if (existing.status === 'in_progress') return { kind: 'in_progress' };
      return {
        kind: 'replay',
        status: existing.responseStatus ?? 200,
        body: existing.responseBody ?? '',
        contentType: existing.responseContentType,
      };
    }
    try {
      await execRun(
        db.insert(idempotencyKeys).values({
          id,
          scope: input.scope,
          method: input.method,
          path: input.path.slice(0, 768),
          requestHash,
          status: 'in_progress',
          createdAt: nowIso,
          expiresAt: new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString(),
        })
      );
      return { kind: 'new', id };
    } catch (err) {
      // A concurrent request claimed the key first: loop and read its record.
      const winner = await execGet(db.select({ id: idempotencyKeys.id }).from(idempotencyKeys).where(eq(idempotencyKeys.id, id)));
      if (!winner) throw err;
    }
  }
  return { kind: 'in_progress' };
}

/** Stores the answer for replay. Only the still-in-progress record is completed. */
export async function completeIdempotentRequest(
  db: MayoDB,
  id: string,
  answer: { status: number; body: string; contentType: string | null }
): Promise<void> {
  const { idempotencyKeys } = schemaFor(db);
  await execRun(
    db
      .update(idempotencyKeys)
      .set({
        status: 'completed',
        responseStatus: answer.status,
        responseBody: answer.body,
        responseContentType: answer.contentType,
      })
      .where(and(eq(idempotencyKeys.id, id), eq(idempotencyKeys.status, 'in_progress')))
  );
}

/** Frees the key after a failed attempt, so a retry really runs. */
export async function abandonIdempotentRequest(db: MayoDB, id: string): Promise<void> {
  const { idempotencyKeys } = schemaFor(db);
  await execRun(
    db.delete(idempotencyKeys).where(and(eq(idempotencyKeys.id, id), eq(idempotencyKeys.status, 'in_progress')))
  );
}

/** Deletes records past their 24 hours. Returns how many were removed. */
export async function purgeExpiredIdempotencyKeys(db: MayoDB, nowMs: number = Date.now()): Promise<number> {
  const { idempotencyKeys } = schemaFor(db);
  const where = lt(idempotencyKeys.expiresAt, new Date(nowMs).toISOString());
  const rows = await execAll(db.select({ id: idempotencyKeys.id }).from(idempotencyKeys).where(where));
  if (rows.length === 0) return 0;
  await execRun(db.delete(idempotencyKeys).where(where));
  return rows.length;
}
