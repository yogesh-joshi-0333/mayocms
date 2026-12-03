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
import type { DatabaseConnection, MayoDB } from '../../db/client.js';
import { execTransaction } from '../../db/async-adapter.js';
import type { AuthenticatedUser } from '../auth/auth-service.js';
import { getBackupsDir } from '../db/backup-service.js';
import { createSiteBackup } from '../db/logical-backup.js';
import { sqlFor, type Sql } from '../schema/model-service.js';
import { getTool, ToolError, type AiTool, type ToolContext } from './tool-registry.js';

export type ProposalStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'stale' | 'undone';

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
  reviewedAt: string | null;
}

const ready = new WeakSet<DatabaseConnection>();

/** Creates the AI tables on first use (VARCHAR keys: MySQL cannot index TEXT). */
export async function aiTables(conn: DatabaseConnection): Promise<Sql> {
  const sql = sqlFor(conn);
  if (!ready.has(conn)) {
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_ai_proposals (id VARCHAR(64) PRIMARY KEY, tool VARCHAR(100) NOT NULL, input TEXT NOT NULL, target VARCHAR(255) NOT NULL, ' +
        'diff TEXT NOT NULL, base_hash VARCHAR(64) NOT NULL, status VARCHAR(20) NOT NULL, claim VARCHAR(64), author_id VARCHAR(64) NOT NULL, author_name VARCHAR(255), ' +
        'via VARCHAR(20) NOT NULL, reviewer_id VARCHAR(64), reviewer_name VARCHAR(255), note TEXT, result TEXT, after_hash VARCHAR(64), backup VARCHAR(255), ' +
        'created_at VARCHAR(40) NOT NULL, reviewed_at VARCHAR(40))'
    );
    await sql.run('CREATE TABLE IF NOT EXISTS mayo_ai_settings (name VARCHAR(100) PRIMARY KEY, value TEXT NOT NULL)');
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_ai_audit (id VARCHAR(64) PRIMARY KEY, created_at VARCHAR(40) NOT NULL, user_id VARCHAR(64) NOT NULL, username VARCHAR(255), ' +
        'via VARCHAR(20) NOT NULL, tool VARCHAR(100) NOT NULL, input_summary TEXT, outcome VARCHAR(20) NOT NULL, detail TEXT, proposal_id VARCHAR(64))'
    );
    ready.add(conn);
  }
  return sql;
}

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
    reviewedAt: s('reviewed_at'),
  };
}

/** Stores a proposal for a write tool call; checks the caller's permissions first. */
export async function createProposal(ctx: ToolContext, tool: AiTool, input: unknown): Promise<Proposal> {
  if (tool.kind !== 'write' || !tool.snapshot || !tool.preview) throw new ToolError('NOT_A_WRITE_TOOL', `${tool.name} does not change the site.`, 400);
  await tool.check?.(ctx, input);
  const before = await tool.snapshot(ctx, input);
  const after = await tool.preview(ctx, input, before);
  const sql = await aiTables(ctx.conn);
  const id = randomUUID();
  const diff = { before: before.state, after, changes: diffStates(before.state, after) };
  await sql.run(
    'INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, author_name, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, tool.name, JSON.stringify(input), before.target, JSON.stringify(diff), stateHash(before.state), 'pending', ctx.user.id, ctx.user.username, ctx.via, new Date().toISOString()]
  );
  return (await getProposal(ctx.conn, id))!;
}

export async function getProposal(conn: DatabaseConnection, id: string): Promise<Proposal | null> {
  const sql = await aiTables(conn);
  const [row] = await sql.all('SELECT * FROM mayo_ai_proposals WHERE id = ?', [id]);
  return row ? rowToProposal(row) : null;
}

export async function listProposals(
  conn: DatabaseConnection,
  q: { status?: string; authorId?: string; page?: number; limit?: number } = {}
): Promise<{ items: Proposal[]; total: number; page: number; limit: number }> {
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
