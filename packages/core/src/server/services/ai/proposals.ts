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
import { enqueueJob } from '../jobs/job-queue.js';
import { execAll, execGet, execTransaction } from '../../db/async-adapter.js';
import type { AuthenticatedUser } from '../auth/auth-service.js';
import { getBackupsDir } from '../db/backup-service.js';
import { createSiteBackup } from '../db/logical-backup.js';
import type { Sql } from '../schema/model-service.js';
import { ensureAiTables } from './tables.js';
import { getTool, ToolError, type AiTool, type ToolContext } from './tool-registry.js';

export type ProposalStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'stale' | 'undone' | 'expired';

/** Most proposals that may wait for review at once; the next write tool is refused (#172). */
export const MAX_PENDING_PROPOSALS = 50;
/** A pending proposal expires this long after it was made and can no longer be approved (#172). */
export const PROPOSAL_TTL_MS = 14 * 24 * 60 * 60_000;
export const proposalExpiresAt = (createdAt: string): string => new Date(Date.parse(createdAt) + PROPOSAL_TTL_MS).toISOString();
export const isProposalExpired = (createdAt: string, now: Date = new Date()): boolean =>
  Number.isFinite(Date.parse(createdAt)) && Date.parse(createdAt) + PROPOSAL_TTL_MS <= now.getTime();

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

/** Stable fingerprint of a target's state (key order does not matter). */
export function stateHash(state: unknown): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)])) : v;
  return createHash('sha256').update(JSON.stringify(stable(state ?? null))).digest('hex');
}

export function diffStates(before: Record<string, unknown> | null, after: Record<string, unknown> | null): FieldChange[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys
    .filter((k) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null))
    .map((field) => ({ field, before: before?.[field] ?? null, after: after?.[field] ?? null }));
}

const parse = (v: unknown) => (typeof v === 'string' && v ? (JSON.parse(v) as unknown) : null);

function rowToProposal(r: Record<string, unknown>): Proposal {
  const s = (k: string) => (r[k] == null ? null : String(r[k]));
  return {
    id: String(r.id),
    tool: String(r.tool),
    input: parse(r.input),
    target: String(r.target),
    diff: parse(r.diff) as Proposal['diff'],
    status: String(r.status) as ProposalStatus,
    authorId: String(r.author_id),
    authorName: s('author_name'),
    via: String(r.via),
    reviewerId: s('reviewer_id'),
    reviewerName: s('reviewer_name'),
    note: s('note'),
    result: parse(r.result),
    backup: s('backup'),
    createdAt: String(r.created_at),
    expiresAt: proposalExpiresAt(String(r.created_at)),
    reviewedAt: s('reviewed_at'),
  };
}

/** Marks every pending proposal older than the TTL as expired. Returns how many. */
export async function expireProposals(conn: DatabaseConnection, now: Date = new Date()): Promise<number> {
  const sql = await aiTables(conn);
  const cutoff = new Date(now.getTime() - PROPOSAL_TTL_MS).toISOString();
  const rows = await sql.all("SELECT id FROM mayo_ai_proposals WHERE status = 'pending' AND created_at <= ?", [cutoff]);
  for (const row of rows) {
    await sql.run("UPDATE mayo_ai_proposals SET status = 'expired' WHERE id = ? AND status = 'pending'", [row.id]);
  }
  return rows.length;
}

/** Queues the daily expiry sweep if none is waiting (best effort; lazy expiry also runs on read). */
export async function scheduleProposalExpiry(db: MayoDB, runAtMs: number = Date.now() + 24 * 60 * 60_000): Promise<void> {
  const { backgroundJobs } = schemaFor(db);
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.type, 'ai:expire-proposals'), eq(backgroundJobs.status, 'pending')))
  );
  if (pending) return;
  await enqueueJob(db, { type: 'ai:expire-proposals', uniqueKey: 'ai:expire-proposals', runAt: new Date(runAtMs).toISOString() });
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
    for (const a of approvers) {
      await sendMail({
        to: a.email,
        subject: 'An AI proposal is waiting for review',
        text: [
          `An AI client (${proposal.authorName ?? proposal.authorId}, via ${proposal.via}) proposed a change and nothing has been changed yet.`,
          '',
          `Proposal: ${proposal.id}`,
          `Tool: ${proposal.tool}`,
          `Target: ${proposal.target}`,
          `It expires on ${proposal.expiresAt.slice(0, 10)} if nobody reviews it.`,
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
  await sql.run(
    'INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, author_name, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, tool.name, JSON.stringify(input), before.target, JSON.stringify(diff), stateHash(before.state), 'pending', ctx.user.id, ctx.user.username, ctx.via, new Date().toISOString()]
  );
  const proposal = (await getProposal(ctx.conn, id))!;
  void notifyApprovers(ctx.conn, proposal);
  void scheduleProposalExpiry(ctx.db).catch(() => undefined);
  return proposal;
}

export async function getProposal(conn: DatabaseConnection, id: string): Promise<Proposal | null> {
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
    if (!value) continue;
    where.push(`${column} = ?`);
    params.push(value);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 20) || 20, 1), 100);
  const page = Math.max(Math.trunc(q.page ?? 1) || 1, 1);
  const [count] = await sql.all(`SELECT COUNT(*) AS n FROM mayo_ai_proposals${clause}`, params);
  const rows = await sql.all(`SELECT * FROM mayo_ai_proposals${clause} ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params);
  return { items: rows.map(rowToProposal), total: Number(count?.n ?? 0), page, limit };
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

/** Moves a proposal from `from` to 'applying' for one caller only (no double apply or undo). */
async function claim(sql: Sql, id: string, from: ProposalStatus): Promise<void> {
  const token = randomUUID();
  await sql.run("UPDATE mayo_ai_proposals SET status = 'applying', claim = ? WHERE id = ? AND status = ?", [token, id, from]);
  const [row] = await sql.all('SELECT claim, status FROM mayo_ai_proposals WHERE id = ?', [id]);
  if (row?.claim !== token || row.status !== 'applying') throw new ToolError('PROPOSAL_BUSY', 'This proposal was changed by someone else. Reload and try again.', 409);
}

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
  await claim(sql, id, 'pending');
  const now = new Date().toISOString();
  const finish = (status: ProposalStatus, extra: { result?: unknown; afterHash?: string; backup?: string | null }) =>
    sql.run('UPDATE mayo_ai_proposals SET status = ?, reviewer_id = ?, reviewer_name = ?, note = ?, reviewed_at = ?, result = ?, after_hash = ?, backup = ? WHERE id = ?', [
      status,
      reviewer.id,
      reviewer.username,
      note.slice(0, 2000) || null,
      now,
      extra.result === undefined ? null : JSON.stringify(extra.result),
      extra.afterHash ?? null,
      extra.backup ?? null,
      id,
    ]);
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
    if (applied.after.target !== p.target) await sql.run('UPDATE mayo_ai_proposals SET target = ? WHERE id = ?', [applied.after.target, id]);
  } catch (err) {
    // Nothing was written (the transaction rolled back): back to the inbox, unless it went stale.
    if (!(err instanceof ToolError && err.code === 'STALE')) await sql.run("UPDATE mayo_ai_proposals SET status = 'pending', claim = NULL WHERE id = ?", [id]);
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
  await claim(sql, id, 'pending');
  await sql.run("UPDATE mayo_ai_proposals SET status = 'rejected', reviewer_id = ?, reviewer_name = ?, note = ?, reviewed_at = ? WHERE id = ?", [
    reviewer.id,
    reviewer.username,
    note.slice(0, 2000) || null,
    new Date().toISOString(),
    id,
  ]);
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
  await claim(sql, id, 'applied');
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
    await sql.run("UPDATE mayo_ai_proposals SET status = 'applied', claim = NULL WHERE id = ?", [id]);
    throw err;
  }
  await sql.run("UPDATE mayo_ai_proposals SET status = 'undone' WHERE id = ?", [id]);
  return (await getProposal(conn, id))!;
}
