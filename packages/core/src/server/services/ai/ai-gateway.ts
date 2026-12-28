/**
 * @module services/ai/ai-gateway.ts
 * @description The one entry for tool calls from MCP, REST and the CLI. For AI clients it applies
 * the AI policy (per site and per role) and turns write tools into proposals unless the policy
 * allows a direct write of a low-risk tool.
 */

import { randomUUID } from 'node:crypto';
import type { DatabaseConnection } from '../../db/client.js';
import { aiTables, createProposal, type Proposal } from './proposals.js';
import { prepareTool, ToolError, toolRisk, type ToolContext } from './tool-registry.js';

export const POLICY_MODES = ['off', 'read', 'proposals', 'direct'] as const;
export type PolicyMode = (typeof POLICY_MODES)[number];
export interface AiPolicy {
  /** off: no AI tools; read: read tools only; proposals: writes become proposals; direct: low-risk writes run at once. */
  site: PolicyMode;
  /** Per-role override; a role can only be stricter than the site. */
  roles: Record<string, PolicyMode>;
}

export const DEFAULT_POLICY: AiPolicy = { site: 'proposals', roles: {} };

const isMode = (v: unknown): v is PolicyMode => POLICY_MODES.includes(v as PolicyMode);

export async function getAiPolicy(conn: DatabaseConnection): Promise<AiPolicy> {
  const sql = await aiTables(conn);
  const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'policy'");
  try {
    const raw = row ? (JSON.parse(String(row.value)) as Partial<AiPolicy>) : {};
    const roles = Object.fromEntries(Object.entries(raw.roles ?? {}).filter(([, m]) => isMode(m))) as Record<string, PolicyMode>;
    return { site: isMode(raw.site) ? raw.site : DEFAULT_POLICY.site, roles };
  } catch {
    return DEFAULT_POLICY;
  }
}

export async function setAiPolicy(conn: DatabaseConnection, input: unknown): Promise<AiPolicy> {
  const raw = (input ?? {}) as Partial<AiPolicy>;
  if (!isMode(raw.site)) throw new ToolError('VALIDATION_ERROR', `site must be one of: ${POLICY_MODES.join(', ')}.`, 400);
  const roles: Record<string, PolicyMode> = {};
  for (const [role, mode] of Object.entries((raw.roles ?? {}) as Record<string, unknown>)) {
    if (mode === null || mode === '' || mode === undefined) continue; // "same as site"
    if (!isMode(mode) || !/^[a-z0-9_-]{1,64}$/.test(role)) throw new ToolError('VALIDATION_ERROR', `Invalid policy for role '${role}'.`, 400);
    roles[role] = mode;
  }
  const policy = { site: raw.site, roles };
  const sql = await aiTables(conn);
  // Plain DELETE + INSERT so the same SQL runs on every engine.
  await sql.run("DELETE FROM mayo_ai_settings WHERE name = 'policy'");
  await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('policy', ?)", [JSON.stringify(policy)]);
  return policy;
}

/** The stricter of the site policy and the role's policy. */
export function effectiveMode(policy: AiPolicy, roleId: string): PolicyMode {
  const role = policy.roles[roleId];
  if (!role) return policy.site;
  return POLICY_MODES[Math.min(POLICY_MODES.indexOf(policy.site), POLICY_MODES.indexOf(role))]!;
}

export interface ProposalResult {
  proposal: Pick<Proposal, 'id' | 'status' | 'tool' | 'target' | 'diff' | 'createdAt' | 'expiresAt'>;
  message: string;
}

export type AuditOutcome = 'ok' | 'proposal' | 'denied' | 'error' | 'approved' | 'rejected' | 'undone';

export interface AuditEntry {
  id: string;
  createdAt: string;
  userId: string;
  username: string | null;
  via: string;
  tool: string;
  inputSummary: string | null;
  outcome: AuditOutcome;
  detail: string | null;
  proposalId: string | null;
}

/** Names whose value is a secret: the audit log keeps the name and hides the value. */
const SECRET_NAME = /pass(word|wd|phrase)?|secret|token|api[-_]?key|authorization|credential|private[-_]?key|cookie/i;

/** What the audit log keeps of a tool's input: the first 500 characters of its JSON, with secret values hidden. */
export function summariseInput(input: unknown): string {
  const json = JSON.stringify(input, (key, value: unknown) => (key && SECRET_NAME.test(key) && typeof value !== 'object' ? '[hidden]' : value)) ?? '';
  return json.slice(0, 500);
}

export async function recordAudit(
  conn: DatabaseConnection,
  e: { user: { id: string; username: string }; via: string; tool: string; input?: unknown; outcome: AuditOutcome; detail?: string; proposalId?: string }
): Promise<void> {
  const sql = await aiTables(conn);
  const input = e.input === undefined ? null : summariseInput(e.input);
  await sql.run(
    'INSERT INTO mayo_ai_audit (id, created_at, user_id, username, via, tool, input_summary, outcome, detail, proposal_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), new Date().toISOString(), e.user.id, e.user.username, e.via, e.tool.slice(0, 100), input, e.outcome, e.detail?.slice(0, 1000) ?? null, e.proposalId ?? null]
  );
}

export async function listAudit(
  conn: DatabaseConnection,
  q: { tool?: string; user?: string; outcome?: string; via?: string; page?: number; limit?: number } = {}
): Promise<{ items: AuditEntry[]; total: number; page: number; limit: number }> {
  const sql = await aiTables(conn);
  const where: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of [['tool', q.tool], ['username', q.user], ['outcome', q.outcome], ['via', q.via]] as const) {
    if (!value) continue;
    where.push(`${column} = ?`);
    params.push(value);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50) || 50, 1), 200);
  const page = Math.max(Math.trunc(q.page ?? 1) || 1, 1);
  const [count] = await sql.all(`SELECT COUNT(*) AS n FROM mayo_ai_audit${clause}`, params);
  const rows = await sql.all(`SELECT * FROM mayo_ai_audit${clause} ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params);
  const str = (v: unknown) => (v == null ? null : String(v));
  return {
    items: rows.map((r) => ({
      id: String(r.id),
      createdAt: String(r.created_at),
      userId: String(r.user_id),
      username: str(r.username),
      via: String(r.via),
      tool: String(r.tool),
      inputSummary: str(r.input_summary),
      outcome: String(r.outcome) as AuditOutcome,
      detail: str(r.detail),
      proposalId: str(r.proposal_id),
    })),
    total: Number(count?.n ?? 0),
    page,
    limit,
  };
}

/** Runs a tool for MCP, REST or the CLI. AI clients go through the AI policy and proposals, and every AI call is audited. */
export async function invokeTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<unknown> {
  if (!ctx.ai) {
    const { tool, input } = prepareTool(ctx, name, rawInput);
    return tool.run(ctx, input);
  }
  const audit = (outcome: AuditOutcome, detail?: string, proposalId?: string) =>
    recordAudit(ctx.conn, { user: ctx.user, via: ctx.via, tool: name, input: rawInput, outcome, detail, proposalId });
  let result: unknown;
  try {
    const { tool, input } = prepareTool(ctx, name, rawInput);
    const mode = effectiveMode(await getAiPolicy(ctx.conn), ctx.user.roleId);
    if (mode === 'off') throw new ToolError('AI_DISABLED', 'AI tools are turned off for this site or your role (Admin → AI Policy & Log).', 403, true);
    if (tool.kind === 'write' && mode === 'read') throw new ToolError('AI_READ_ONLY', 'The AI policy allows read tools only (Admin → AI Policy & Log).', 403, true);
    const lowRisk = typeof tool.lowRisk === 'function' ? await tool.lowRisk(ctx, input as never) : Boolean(tool.lowRisk);
    if (tool.kind === 'read' || (mode === 'direct' && lowRisk && toolRisk(tool) === 'low' && tool.reversible === true)) {
      result = await tool.run(ctx, input);
    } else {
      const p = await createProposal(ctx, tool, input);
      await audit('proposal', undefined, p.id);
      const proposal: ProposalResult = {
        proposal: { id: p.id, status: p.status, tool: p.tool, target: p.target, diff: p.diff, createdAt: p.createdAt, expiresAt: p.expiresAt },
        message: `Nothing was changed yet: proposal ${p.id} waits for a human to approve it in Admin → AI Proposals.`,
      };
      return proposal;
    }
  } catch (err) {
    const denied = err instanceof ToolError && err.httpStatus === 403;
    await audit(denied ? 'denied' : 'error', err instanceof Error ? err.message : String(err));
    throw err;
  }
  await audit('ok');
  return result;
}
