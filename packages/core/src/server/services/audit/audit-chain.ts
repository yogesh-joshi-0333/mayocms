/**
 * Tamper-evident audit chain primitives (pure, no DB access).
 *
 * Each entry stores `prevHash` and `hash = sha256(prevHash + "\n" + canonical(entry))`.
 * Editing, deleting or reordering any stored entry breaks verification from
 * that point on. Persistence is layered on top of these helpers.
 */
import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditEntryInput {
  /** ISO-8601 timestamp. */
  at: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  /** Free-form JSON-serialisable details (e.g. `{ before, after }`). */
  details?: unknown;
}

export interface ChainedAuditEntry extends AuditEntryInput {
  seq: number;
  prevHash: string;
  hash: string;
}

/** Stable JSON: object keys sorted recursively so hashes do not depend on key order. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function computeEntryHash(prevHash: string, entry: AuditEntryInput): string {
  const body = canonicalJson({
    at: entry.at,
    actorId: entry.actorId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    details: entry.details ?? null,
  });
  return createHash('sha256').update(`${prevHash}\n${body}`).digest('hex');
}

export function chainEntry(
  prev: Pick<ChainedAuditEntry, 'seq' | 'hash'> | null,
  entry: AuditEntryInput,
): ChainedAuditEntry {
  const prevHash = prev?.hash ?? GENESIS_HASH;
  return { ...entry, seq: (prev?.seq ?? 0) + 1, prevHash, hash: computeEntryHash(prevHash, entry) };
}

export type ChainVerification = { ok: true; count: number } | { ok: false; count: number; brokenAtSeq: number; reason: string };

/**
 * Verifies entries in ascending `seq` order. `anchor` is the hash of the entry
 * immediately before the first supplied one (omit when starting at genesis,
 * e.g. after retention purged older rows).
 */
export function verifyChain(entries: readonly ChainedAuditEntry[], anchor?: { seq: number; hash: string }): ChainVerification {
  let prevHash = anchor?.hash ?? GENESIS_HASH;
  let prevSeq = anchor?.seq ?? 0;
  let count = 0;
  for (const e of entries) {
    if (e.seq !== prevSeq + 1) return { ok: false, count, brokenAtSeq: e.seq, reason: 'sequence gap or reorder' };
    if (e.prevHash !== prevHash) return { ok: false, count, brokenAtSeq: e.seq, reason: 'prevHash mismatch' };
    if (computeEntryHash(e.prevHash, e) !== e.hash) return { ok: false, count, brokenAtSeq: e.seq, reason: 'hash mismatch (entry modified)' };
    prevHash = e.hash;
    prevSeq = e.seq;
    count++;
  }
  return { ok: true, count };
}
