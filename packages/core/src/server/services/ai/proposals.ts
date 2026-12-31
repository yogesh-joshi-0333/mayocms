/**
 * @module services/ai/proposals.ts
 * @description AI Proposals inbox. A write tool called by an AI client stores a proposal (tool, input,
 * before/after diff, author) instead of writing. A human approves it (applied with the approver's
 * permissions, inside a transaction, after a backup) or rejects it. Tables are created on first use
 * with portable SQL (SQLite, PostgreSQL, MySQL), like `mayo_models`; no core migration.
 *
 * Backups: schema tools (`backup: 'full'`, e.g. create_model) take a full site backup first; record
 * tools (posts, settings) keep a snapshot of the record's previous state in the proposal, which is
 * enough to restore one record and much cheaper than a database copy.
 */

import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { schemaFor, type DatabaseConnection, type MayoDB } from '../../db/client.js';
import { isEmailConfigured, sendMail } from '../email/mailer.js';
import { ensureScheduledTask } from '../jobs/scheduler-registry.js';
import { execAll, execGet, execTransaction } from '../../db/async-adapter.js';
import type { AuthenticatedUser } from '../auth/auth-service.js';
import { getBackupsDir } from '../db/backup-service.js';
import { createSiteBackup } from '../db/logical-backup.js';
import type { Sql } from '../schema/model-service.js';
import { ensureAiTables } from './tables.js';
import { getTool, ToolError, type AiTool, type ToolContext } from './tool-registry.js';

import { enqueueJob } from '../jobs/job-queue.js';
export type ProposalStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'stale' | 'undone' | 'expired';

/** Most proposals that may wait for review at once; the next write tool is refused (#172). */
export const MAX_PENDING_PROPOSALS = 50;
/** A pending proposal expires this long after it was made and can no longer be approved (#172). */
export const PROPOSAL_TTL_MS = 14 * 24 * 60 * 60_000;
/** '' when the stored creation time is damaged: such a proposal is expired, never approvable. */
export const proposalExpiresAt = (createdAt: string): string => {
  const at = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
  return Number.isFinite(at) ? new Date(at + PROPOSAL_TTL_MS).toISOString() : '';
};
export const isProposalExpired = (createdAt: string, now: Date = new Date()): boolean => {
  const at = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
  const nowMs = now instanceof Date && Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
  return !Number.isFinite(at) || at + PROPOSAL_TTL_MS <= nowMs;
};

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface Proposal {
  id: string;
  tool: string;
  input: unknown;
  target: string;
  diff: { before: Record<string, unknown> | null; after: Record<string, unknown> | null; changes: FieldChange[] };
  status: ProposalStatus;
  authorId: string;
  authorName: string | null;
  via: string;
  reviewerId: string | null;
  reviewerName: string | null;
  note: string | null;
  result: unknown;
  backup: string | null;
  createdAt: string;
  /** When a pending proposal stops being approvable (createdAt + 14 days). */
  expiresAt: string;
  reviewedAt: string | null;
}

/** Creates the AI tables on first use (see ./tables.ts, shared with backups and db:switch). */
export const aiTables = ensureAiTables;

/**
 * Canonical text of a state value, with the kind of every value named: JSON alone would reshape
 * NaN/undefined/Date/Map into null/missing/text/{} and two different states would hash the same,
 * so a changed target could pass the stale check. Cycles and unsupported values are refused.
 */
function canonicalState(value: unknown, seen = new WeakSet<object>(), depth = 0): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'boolean') return `bool:${value}`;
  if (typeof value === 'number') return `num:${Object.is(value, -0) ? '-0' : String(value)}`;
  if (typeof value === 'string') return `str:${JSON.stringify(value)}`;
  if (typeof value === 'bigint') return `bigint:${value}`;
  if (typeof value !== 'object') throw new Error(`Unsupported value in proposal state: ${typeof value}.`);
  if (value instanceof Date) return `date:${Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString()}`;
  if (depth >= 100) throw new Error('Unsupported value in proposal state: nested too deep.');
  if (seen.has(value)) throw new Error('Circular value in proposal state.');
  seen.add(value);
  try {
    if (Array.isArray(value)) return `arr:[${value.map((v) => canonicalState(v, seen, depth + 1)).join(',')}]`;
    if (value instanceof Map) {
      const entries = [...value.entries()].map(([k, v]) => `${canonicalState(k, seen, depth + 1)}=>${canonicalState(v, seen, depth + 1)}`).sort();
      return `map:{${entries.join(',')}}`;
    }
    if (value instanceof Set) return `set:{${[...value].map((v) => canonicalState(v, seen, depth + 1)).sort().join(',')}}`;
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) throw new Error('Unsupported value in proposal state: not a plain object.');
    const entries = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalState((value as Record<string, unknown>)[k], seen, depth + 1)}`);
    return `obj:{${entries.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/** Stable fingerprint of a target's state (key order does not matter). */
export function stateHash(state: unknown): string {
  return createHash('sha256').update(canonicalState(state ?? null)).digest('hex');
}

const asState = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function diffStates(before: Record<string, unknown> | null, after: Record<string, unknown> | null): FieldChange[] {
  const b = asState(before);
  const a = asState(after);
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])];
  const same = (x: unknown, y: unknown): boolean => {
    try {
      return canonicalState(x) === canonicalState(y);
    } catch {
      return false;
    }
  };
  return keys
    .filter((k) => !same(b && k in b ? b[k] : null, a && k in a ? a[k] : null))
    .map((field) => ({ field, before: b?.[field] ?? null, after: a?.[field] ?? null }));
}

/** Stored JSON, or null when damaged: one bad row must not brick the whole inbox. */
const parse = (v: unknown): unknown => {
  if (typeof v !== 'string' || !v) return null;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return null;
  }
};

const PROPOSAL_STATUSES: ProposalStatus[] = ['pending', 'applying', 'applied', 'rejected', 'stale', 'undone', 'expired'];

function rowToProposal(r: Record<string, unknown>): Proposal {
  const s = (k: string) => (r[k] == null ? null : String(r[k]));
  const rawDiff = parse(r.diff) as Partial<Proposal['diff']> | null;
  const changes = Array.isArray(rawDiff?.changes)
    ? rawDiff.changes
        .filter((c): c is FieldChange => Boolean(c) && typeof c === 'object' && typeof (c as FieldChange).field === 'string')
        .slice(0, 500)
        .map((c) => ({ field: c.field.slice(0, 255), before: c.before ?? null, after: c.after ?? null }))
    : [];
  const createdAt = String(r.created_at ?? '');
  const status = PROPOSAL_STATUSES.includes(r.status as ProposalStatus) ? (r.status as ProposalStatus) : 'expired';
  return {
    id: String(r.id ?? ''),
    tool: String(r.tool ?? ''),
    input: parse(r.input),
    target: String(r.target ?? ''),
    diff: { before: asState(rawDiff?.before), after: asState(rawDiff?.after), changes },
    // A pending row with a damaged creation time is expired, whatever the sweep last wrote.
    status: status === 'pending' && isProposalExpired(createdAt) ? 'expired' : status,
    authorId: String(r.author_id ?? ''),
    authorName: s('author_name'),
    via: String(r.via ?? ''),
    reviewerId: s('reviewer_id'),
    reviewerName: s('reviewer_name'),
    note: s('note'),
    result: parse(r.result),
    backup: s('backup'),
    createdAt,
    expiresAt: proposalExpiresAt(createdAt),
    reviewedAt: s('reviewed_at'),
  };
}

/** Marks every pending proposal older than the TTL as expired. Returns how many. */
export async function expireProposals(conn: DatabaseConnection, now: Date = new Date()): Promise<number> {
  const sql = await aiTables(conn);
  // Checked in code, not by text comparison: a damaged creation time ('not-a-date') sorts after any
  // cutoff and would stay pending for ever. Bounded per sweep; the next read sweeps again.
  const rows = await sql.all("SELECT id, created_at FROM mayo_ai_proposals WHERE status = 'pending' ORDER BY created_at LIMIT 1000");
  let expired = 0;
  for (const row of rows) {
    if (!isProposalExpired(String(row.created_at ?? ''), now)) continue;
    await sql.run("UPDATE mayo_ai_proposals SET status = 'expired' WHERE id = ? AND status = 'pending'", [row.id]);
    expired++;
  }
  return expired;
}

/** Queues the daily expiry sweep if none is waiting (best effort; lazy expiry also runs on read). */
export async function scheduleProposalExpiry(db: MayoDB, runAtMs: number = Date.now() + 24 * 60 * 60_000): Promise<void> {
  const { backgroundJobs } = schemaFor(db);
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.type, 'ai:expire-proposals'), eq(backgroundJobs.status, 'pending')))
  );
  if (pending) return;
  const runAt = Number.isFinite(runAtMs) ? runAtMs : Date.now() + 24 * 60 * 60_000;
  await enqueueJob(db, { type: 'ai:expire-proposals', uniqueKey: 'ai:expire-proposals', runAt: new Date(runAt).toISOString() });
}

/**
 * Emails the people who may approve proposals (active super-admins and holders of
 * `settings:manage`) that one is waiting. Best effort and only when mail is configured;
 * the proposal input/diff is never included. Never throws.
 */
export async function notifyApprovers(conn: DatabaseConnection, proposal: Proposal): Promise<void> {
  try {
    if (!isEmailConfigured()) return;
    const { users, rolePermissions } = schemaFor(conn.db);
    const approverRoles = await execAll(
      conn.db.select({ roleId: rolePermissions.roleId }).from(rolePermissions).where(eq(rolePermissions.permissionId, 'settings:manage'))
    );
    const roleIds = [...new Set(['super-admin', ...approverRoles.map((r) => r.roleId)])];
    const approvers = await execAll(
      conn.db.select({ email: users.email }).from(users).where(and(inArray(users.roleId, roleIds), eq(users.status, 'active')))
    );
    // One line each, bounded: a stored name/target must not forge extra lines in the mail.
    const line = (v: unknown, max = 200) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(0, max);
    const emails = [...new Set(approvers.map((a) => a.email).filter((e) => typeof e === 'string' && e))].slice(0, 50);
    for (const email of emails) {
      await sendMail({
        to: email,
        subject: 'An AI proposal is waiting for review',
        text: [
          `An AI client (${line(proposal.authorName ?? proposal.authorId)}, via ${line(proposal.via, 20)}) proposed a change and nothing has been changed yet.`,
          '',
          `Proposal: ${line(proposal.id, 64)}`,
          `Tool: ${line(proposal.tool, 100)}`,
          `Target: ${line(proposal.target, 255)}`,
          `It expires on ${line(proposal.expiresAt, 10)} if nobody reviews it.`,
          '',
          'Review it under Admin → AI Proposals, where you can see the diff and approve or reject it.',
        ].join('\n'),
      });
    }
  } catch {
    /* a notification must never fail the proposal */
  }
}

/** Stores a proposal for a write tool call; checks the caller's permissions first. */
export async function createProposal(ctx: ToolContext, tool: AiTool, input: unknown): Promise<Proposal> {
  if (tool.kind !== 'write' || !tool.snapshot || !tool.preview) throw new ToolError('NOT_A_WRITE_TOOL', `${tool.name} does not change the site.`, 400);
  await tool.check?.(ctx, input);
  const before = await tool.snapshot(ctx, input);
  const after = await tool.preview(ctx, input, before);
  const sql = await aiTables(ctx.conn);
  await expireProposals(ctx.conn);
  const [pending] = await sql.all("SELECT COUNT(*) AS n FROM mayo_ai_proposals WHERE status = 'pending'");
  if (Number(pending?.n ?? 0) >= MAX_PENDING_PROPOSALS) {
    throw new ToolError(
      'AI_QUEUE_FULL',
      `${MAX_PENDING_PROPOSALS} AI proposals are already waiting for review. A human must approve or reject some in Admin → AI Proposals before more can be made.`,
      429
    );
  }
  const id = randomUUID();
  const diff = { before: before.state, after, changes: diffStates(before.state, after) };
  // Bounded, plain JSON only: an oversized or unserialisable proposal is refused now, not stored
  // as a row the inbox can never read back.
  let inputJson: string;
  let diffJson: string;
  try {
    inputJson = JSON.stringify(input) ?? 'null';
    diffJson = JSON.stringify(diff);
  } catch {
    throw new ToolError('PROPOSAL_INVALID', 'This change cannot be stored as a proposal.', 400);
  }
  if (inputJson.length > 256 * 1024 || diffJson.length > 1024 * 1024) {
    throw new ToolError('PROPOSAL_TOO_LARGE', 'This change is too large to store as a proposal.', 413);
  }
  await sql.run(
    'INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, author_name, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      String(tool.name).slice(0, 100),
      inputJson,
      String(before.target ?? '').slice(0, 255),
      diffJson,
      stateHash(before.state),
      'pending',
      String(ctx.user.id ?? '').slice(0, 64),
      String(ctx.user.username ?? '').slice(0, 255) || null,
      String(ctx.via ?? '').slice(0, 20),
      new Date().toISOString(),
    ]
  );
  const proposal = (await getProposal(ctx.conn, id))!;
  void notifyApprovers(ctx.conn, proposal);
  void ensureScheduledTask(ctx.db, 'ai:expire-proposals').catch(() => undefined);
  return proposal;
}

export async function getProposal(conn: DatabaseConnection, id: string): Promise<Proposal | null> {
  if (typeof id !== 'string' || !id || id.length > 64) return null;
  await expireProposals(conn);
  const sql = await aiTables(conn);
  const [row] = await sql.all('SELECT * FROM mayo_ai_proposals WHERE id = ?', [id]);
  return row ? rowToProposal(row) : null;
}

export async function listProposals(
  conn: DatabaseConnection,
  q: { status?: string; authorId?: string; page?: number; limit?: number } = {}
): Promise<{ items: Proposal[]; total: number; page: number; limit: number }> {
  await expireProposals(conn);
  const sql = await aiTables(conn);
  const where: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of [['status', q.status], ['author_id', q.authorId]] as const) {
    if (typeof value !== 'string' || !value) continue;
    where.push(`${column} = ?`);
    params.push(value.slice(0, 64));
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 20) || 20, 1), 100);
  const page = Math.min(Math.max(Math.trunc(q.page ?? 1) || 1, 1), 100_000);
  const [count] = await sql.all(`SELECT COUNT(*) AS n FROM mayo_ai_proposals${clause}`, params);
  const rows = await sql.all(`SELECT * FROM mayo_ai_proposals${clause} ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params);
  return { items: rows.map(rowToProposal), total: Number.isFinite(Number(count?.n)) ? Number(count?.n) : 0, page, limit };
}

function reviewerContext(conn: DatabaseConnection, siteDir: string, user: AuthenticatedUser, db: MayoDB = conn.db): ToolContext {
  return { conn, db, user, siteDir, ai: false, via: 'admin' };
}

/** The tool and parsed input of a stored proposal, with the reviewer's permissions checked again. */
async function recheck(ctx: ToolContext, p: Proposal): Promise<{ tool: AiTool; input: unknown }> {
  const tool = getTool(p.tool);
  if (!tool?.snapshot || !tool.restore) throw new ToolError('UNKNOWN_TOOL', `Tool '${p.tool}' is not available.`, 409);
  const refusal = tool.deny?.(ctx);
  if (refusal) throw new ToolError('FORBIDDEN', `You cannot apply this proposal: ${refusal}`, 403);
  const input = tool.input.parse(p.input);
  await tool.check?.(ctx, input);
  return { tool, input };
}

/** Moves a proposal from `from` to 'applying' for one caller only (no double apply or undo). Returns the claim token. */
async function claim(sql: Sql, id: string, from: ProposalStatus): Promise<string> {
  const token = randomUUID();
  await sql.run("UPDATE mayo_ai_proposals SET status = 'applying', claim = ? WHERE id = ? AND status = ?", [token, id, from]);
  const [row] = await sql.all('SELECT claim, status FROM mayo_ai_proposals WHERE id = ?', [id]);
  if (row?.claim !== token || row.status !== 'applying') throw new ToolError('PROPOSAL_BUSY', 'This proposal was changed by someone else. Reload and try again.', 409);
  return token;
}

const noteText = (note: unknown): string | null => (typeof note === 'string' ? [...note].slice(0, 2000).join('') || null : null);

/** A tool result as stored JSON: a circular/BigInt/oversized result becomes a marker, never a failed finish. */
const resultJson = (result: unknown): string => {
  try {
    const json = JSON.stringify(result) ?? 'null';
    return json.length <= 256 * 1024 ? json : JSON.stringify({ unreadable: 'result too large to store' });
  } catch {
    return JSON.stringify({ unreadable: 'result could not be stored' });
  }
};

const inTx = <T>(conn: DatabaseConnection, tool: AiTool, fn: (db: MayoDB) => Promise<T>) =>
  tool.transactional === false ? fn(conn.db) : execTransaction(conn.db, (tx) => fn(tx));

export async function approveProposal(conn: DatabaseConnection, siteDir: string, reviewer: AuthenticatedUser, id: string, note = ''): Promise<Proposal> {
  const p = await getProposal(conn, id);
  if (!p) throw new ToolError('NOT_FOUND', 'Proposal not found.', 404);
  if (p.status === 'expired') throw new ToolError('PROPOSAL_EXPIRED', 'This proposal expired 14 days after it was made, so it can no longer be approved. Ask the AI for a new proposal.', 409);
  if (p.status !== 'pending') throw new ToolError('NOT_PENDING', `This proposal is ${p.status}.`, 409);
  const ctx = reviewerContext(conn, siteDir, reviewer);
  const { tool, input } = await recheck(ctx, p);
  const sql = await aiTables(conn);
  const [{ base_hash: baseHash } = {}] = await sql.all('SELECT base_hash FROM mayo_ai_proposals WHERE id = ?', [id]);
  const token = await claim(sql, id, 'pending');
  const now = new Date().toISOString();
  // Only the claim holder may finish or release the proposal.
  const finish = (status: ProposalStatus, extra: { result?: unknown; afterHash?: string; backup?: string | null }) =>
    sql.run(
      "UPDATE mayo_ai_proposals SET status = ?, reviewer_id = ?, reviewer_name = ?, note = ?, reviewed_at = ?, result = ?, after_hash = ?, backup = ?, claim = NULL WHERE id = ? AND claim = ? AND status = 'applying'",
      [
        status,
        String(reviewer.id ?? '').slice(0, 64),
        String(reviewer.username ?? '').slice(0, 255) || null,
        noteText(note),
        now,
        extra.result === undefined ? null : resultJson(extra.result),
        extra.afterHash ?? null,
        extra.backup ?? null,
        id,
        token,
      ]
    );
  try {
    const backup = tool.backup === 'full' ? (await createSiteBackup(conn, { backupsDir: getBackupsDir(siteDir), prefix: 'mayo-ai-proposal' })).fileName : null;
    const applied = await inTx(conn, tool, async (db) => {
      const c = { ...ctx, db };
      const current = await tool.snapshot!(c, input);
      if (stateHash(current.state) !== baseHash) return null;
      const output = await tool.run(c, input);
      const after = await tool.snapshot!(c, input, output);
      return { output, after };
    });
    if (!applied) {
      await finish('stale', {});
      throw new ToolError('STALE', `${p.target} changed after the proposal was made, so it was not applied. Ask the AI for a new proposal.`, 409);
    }
    await finish('applied', { result: applied.output, afterHash: stateHash(applied.after.state), backup });
    if (applied.after.target !== p.target) {
      await sql.run("UPDATE mayo_ai_proposals SET target = ? WHERE id = ? AND status = 'applied'", [String(applied.after.target ?? '').slice(0, 255), id]);
    }
  } catch (err) {
    // Nothing was written (the transaction rolled back): back to the inbox, unless it went stale.
    if (!(err instanceof ToolError && err.code === 'STALE')) {
      await sql.run("UPDATE mayo_ai_proposals SET status = 'pending', claim = NULL WHERE id = ? AND claim = ? AND status = 'applying'", [id, token]);
    }
    throw err;
  }
  return (await getProposal(conn, id))!;
}

export async function rejectProposal(conn: DatabaseConnection, reviewer: AuthenticatedUser, id: string, note = ''): Promise<Proposal> {
  const p = await getProposal(conn, id);
  if (!p) throw new ToolError('NOT_FOUND', 'Proposal not found.', 404);
  if (p.status === 'expired') throw new ToolError('PROPOSAL_EXPIRED', 'This proposal already expired, so there is nothing to reject.', 409);
  if (p.status !== 'pending') throw new ToolError('NOT_PENDING', `This proposal is ${p.status}.`, 409);
  const sql = await aiTables(conn);
  const token = await claim(sql, id, 'pending');
  await sql.run(
    "UPDATE mayo_ai_proposals SET status = 'rejected', reviewer_id = ?, reviewer_name = ?, note = ?, reviewed_at = ?, claim = NULL WHERE id = ? AND claim = ? AND status = 'applying'",
    [String(reviewer.id ?? '').slice(0, 64), String(reviewer.username ?? '').slice(0, 255) || null, noteText(note), new Date().toISOString(), id, token]
  );
  return (await getProposal(conn, id))!;
}

/** Undo an applied proposal: puts back the snapshot if the target has not changed since. */
export async function undoProposal(conn: DatabaseConnection, siteDir: string, reviewer: AuthenticatedUser, id: string): Promise<Proposal> {
  const p = await getProposal(conn, id);
  if (!p) throw new ToolError('NOT_FOUND', 'Proposal not found.', 404);
  if (p.status !== 'applied') throw new ToolError('NOT_APPLIED', `Only applied proposals can be undone; this one is ${p.status}.`, 409);
  const ctx = reviewerContext(conn, siteDir, reviewer);
  const { tool, input } = await recheck(ctx, p).catch((err: unknown) => {
    // A create tool's check fails once the record exists (e.g. "model already exists"); undo needs only access.
    if (err instanceof ToolError && err.code !== 'FORBIDDEN' && err.code !== 'UNKNOWN_TOOL') return { tool: getTool(p.tool)!, input: getTool(p.tool)!.input.parse(p.input) };
    throw err;
  });
  const sql = await aiTables(conn);
  const [{ after_hash: afterHash } = {}] = await sql.all('SELECT after_hash FROM mayo_ai_proposals WHERE id = ?', [id]);
  const token = await claim(sql, id, 'applied');
  try {
    const done = await inTx(conn, tool, async (db) => {
      const c = { ...ctx, db };
      const current = await tool.snapshot!(c, input, p.result);
      if (stateHash(current.state) !== afterHash) return false;
      await tool.restore!(c, { target: p.target, state: p.diff.before }, p.result);
      return true;
    });
    if (!done) {
      throw new ToolError('UNDO_REFUSED', `${p.target} changed after this proposal was applied, so undo would overwrite newer changes. Change it back by hand instead.`, 409);
    }
  } catch (err) {
    await sql.run("UPDATE mayo_ai_proposals SET status = 'applied', claim = NULL WHERE id = ? AND claim = ? AND status = 'applying'", [id, token]);
    throw err;
  }
  await sql.run("UPDATE mayo_ai_proposals SET status = 'undone', claim = NULL WHERE id = ? AND claim = ? AND status = 'applying'", [id, token]);
  return (await getProposal(conn, id))!;
}
