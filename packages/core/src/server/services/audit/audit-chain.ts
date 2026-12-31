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

const MAX_CANONICAL_DEPTH = 100;
const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * Stable JSON: object keys sorted recursively so hashes do not depend on key order.
 * Values JSON would silently reshape (Map/Set/Date/RegExp/typed arrays, BigInt,
 * functions, symbols, NaN/Infinity) are refused: two different details must never
 * hash the same, and stored details must read back as what was hashed. Cycles and
 * nesting past the depth cap are refused instead of overflowing the stack.
 */
export function canonicalJson(value: unknown): string {
  const seen = new Set<object>();
  const write = (v: unknown, depth: number): string => {
    if (v === undefined) return 'null';
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new TypeError('Audit details must be plain JSON data (non-finite number).');
      return JSON.stringify(v);
    }
    if (typeof v !== 'object') throw new TypeError('Audit details must be plain JSON data.');
    if (depth > MAX_CANONICAL_DEPTH) throw new TypeError('Audit details are nested too deeply.');
    if (seen.has(v)) throw new TypeError('Audit details must be plain JSON data (circular value).');
    const proto = Object.getPrototypeOf(v) as unknown;
    if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) {
      throw new TypeError('Audit details must be plain JSON data (only plain objects and arrays).');
    }
    seen.add(v);
    try {
      if (Array.isArray(v)) return `[${v.map((item) => write(item, depth + 1)).join(',')}]`;
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${write(obj[k], depth + 1)}`).join(',')}}`;
    } finally {
      seen.delete(v);
    }
  };
  return write(value, 0);
}

function assertEntryInput(entry: AuditEntryInput): void {
  if (!entry || typeof entry !== 'object') throw new TypeError('Audit entry must be an object.');
  for (const key of ['at', 'action', 'targetType'] as const) {
    if (typeof entry[key] !== 'string' || entry[key] === '') throw new TypeError(`Audit entry ${key} must be text.`);
  }
  for (const key of ['actorId', 'targetId'] as const) {
    if (entry[key] !== null && typeof entry[key] !== 'string') throw new TypeError(`Audit entry ${key} must be text or null.`);
  }
}

export function computeEntryHash(prevHash: string, entry: AuditEntryInput): string {
  if (typeof prevHash !== 'string' || !HASH_RE.test(prevHash)) throw new TypeError('Audit prevHash must be a sha256 hash.');
  assertEntryInput(entry);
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
  if (prev !== null && (!prev || !Number.isSafeInteger(prev.seq) || prev.seq < 1 || typeof prev.hash !== 'string' || !HASH_RE.test(prev.hash))) {
    throw new TypeError('Audit chain tail is damaged (seq/hash).');
  }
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
  if (!Array.isArray(entries)) return { ok: false, count: 0, brokenAtSeq: 1, reason: 'entries are not a list' };
  if (anchor !== undefined && (!anchor || !Number.isSafeInteger(anchor.seq) || anchor.seq < 0 || typeof anchor.hash !== 'string' || !HASH_RE.test(anchor.hash))) {
    return { ok: false, count: 0, brokenAtSeq: 1, reason: 'anchor is damaged' };
  }
  let prevHash = anchor?.hash ?? GENESIS_HASH;
  let prevSeq = anchor?.seq ?? 0;
  let count = 0;
  for (const e of entries) {
    if (!e || typeof e !== 'object' || !Number.isSafeInteger(e.seq) || e.seq < 1 || typeof e.prevHash !== 'string' || !HASH_RE.test(e.prevHash) || typeof e.hash !== 'string' || !HASH_RE.test(e.hash)) {
      return { ok: false, count, brokenAtSeq: prevSeq + 1, reason: 'entry is damaged' };
    }
    if (e.seq !== prevSeq + 1) return { ok: false, count, brokenAtSeq: e.seq, reason: 'sequence gap or reorder' };
    if (e.prevHash !== prevHash) return { ok: false, count, brokenAtSeq: e.seq, reason: 'prevHash mismatch' };
    let recomputed: string;
    try {
      recomputed = computeEntryHash(e.prevHash, e);
    } catch {
      return { ok: false, count, brokenAtSeq: e.seq, reason: 'entry is damaged' };
    }
    if (recomputed !== e.hash) return { ok: false, count, brokenAtSeq: e.seq, reason: 'hash mismatch (entry modified)' };
    prevHash = e.hash;
    prevSeq = e.seq;
    count++;
  }
  return { ok: true, count };
}
