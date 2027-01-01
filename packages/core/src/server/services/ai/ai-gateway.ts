/**
 * @module services/ai/ai-gateway.ts
 * @description The one entry for tool calls from MCP, REST and the CLI. For AI clients it applies
 * the AI policy (per site and per role) and turns write tools into proposals unless the policy
 * allows a direct write of a low-risk tool.
 */

import { randomUUID } from 'node:crypto';
import type { DatabaseConnection } from '../../db/client.js';
import { recordAudit as recordGlobalAudit } from '../audit/audit-log-service.js';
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
const ROLE_ID = /^[a-z0-9_-]{1,64}$/;
const MAX_POLICY_ROLES = 100;
/** A stored policy that cannot be read exactly as written: AI tools stay off until it is saved again. */
const DAMAGED_POLICY: AiPolicy = { site: 'off', roles: {} };

export async function getAiPolicy(conn: DatabaseConnection): Promise<AiPolicy> {
  const sql = await aiTables(conn);
  const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'policy'");
  if (!row) return { site: DEFAULT_POLICY.site, roles: {} };
  try {
    const raw = JSON.parse(String(row.value)) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DAMAGED_POLICY };
    const { site, roles: rawRoles } = raw as { site?: unknown; roles?: unknown };
    // Fail closed: guessing a damaged mode (or dropping a damaged role override, which may have been
    // the stricter one) could turn AI writes on where the owner had turned them off.
    if (!isMode(site)) return { ...DAMAGED_POLICY };
    if (rawRoles !== undefined && (!rawRoles || typeof rawRoles !== 'object' || Array.isArray(rawRoles))) return { ...DAMAGED_POLICY };
    const entries = Object.entries((rawRoles ?? {}) as Record<string, unknown>);
    if (entries.length > MAX_POLICY_ROLES || entries.some(([role, mode]) => !ROLE_ID.test(role) || !isMode(mode))) return { ...DAMAGED_POLICY };
    return { site, roles: Object.fromEntries(entries) as Record<string, PolicyMode> };
  } catch {
    return { ...DAMAGED_POLICY };
  }
}

export async function setAiPolicy(conn: DatabaseConnection, input: unknown): Promise<AiPolicy> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolError('VALIDATION_ERROR', `site must be one of: ${POLICY_MODES.join(', ')}.`, 400);
  }
  const raw = input as Record<string, unknown>;
  if (Object.keys(raw).some((k) => k !== 'site' && k !== 'roles')) throw new ToolError('VALIDATION_ERROR', 'Unknown policy field.', 400);
  if (!isMode(raw.site)) throw new ToolError('VALIDATION_ERROR', `site must be one of: ${POLICY_MODES.join(', ')}.`, 400);
  if (raw.roles !== undefined && (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles))) {
    throw new ToolError('VALIDATION_ERROR', 'roles must be an object of role policies.', 400);
  }
  const entries = Object.entries((raw.roles ?? {}) as Record<string, unknown>);
  if (entries.length > MAX_POLICY_ROLES) throw new ToolError('VALIDATION_ERROR', `At most ${MAX_POLICY_ROLES} role policies.`, 400);
  const roles: Record<string, PolicyMode> = {};
  for (const [role, mode] of entries) {
    if (mode === null || mode === '' || mode === undefined) continue; // "same as site"
    if (!isMode(mode) || !ROLE_ID.test(role)) {
      const shown = role.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 64);
      throw new ToolError('VALIDATION_ERROR', `Invalid policy for role '${shown}'.`, 400);
    }
    roles[role] = mode;
  }
  const policy = { site: raw.site, roles };
  const sql = await aiTables(conn);
  // Plain DELETE + INSERT so the same SQL runs on every engine.
  await sql.run("DELETE FROM mayo_ai_settings WHERE name = 'policy'");
  await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('policy', ?)", [JSON.stringify(policy)]);
  return policy;
}

/** The stricter of the site policy and the role's policy. A damaged policy reads as off. */
export function effectiveMode(policy: AiPolicy, roleId: string): PolicyMode {
  if (!policy || !isMode(policy.site)) return 'off';
  const roles = policy.roles && typeof policy.roles === 'object' && !Array.isArray(policy.roles) ? policy.roles : {};
  const role = typeof roleId === 'string' ? roles[roleId] : undefined;
  if (role === undefined) return policy.site;
  if (!isMode(role)) return 'off';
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

/** Names whose value is a secret: the audit log keeps the name and hides the value, whatever its shape. */
const SECRET_NAME =
  /pass(word|wd|phrase)?|secret|token|api[-_]?key|authorization|credential|private[-_]?key|cookie|bearer|session|(^|[-_])auth($|[-_A-Z])|(^|[-_])otp($|[-_A-Z])|(^|[-_])pin($|[-_A-Z])/i;

/** What the audit log keeps of a tool's input: the first 500 characters of its JSON, with secret values hidden. */
export function summariseInput(input: unknown): string {
  // Walked by hand, bounded, and never via toJSON: a circular, BigInt or throwing value must not
  // crash the audit write (or the tool call it records), and a secret object/array is hidden whole.
  const seen = new WeakSet<object>();
  const walk = (value: unknown, depth: number): unknown => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
    if (typeof value !== 'object') return `[${typeof value}]`;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? '[date]' : value.toISOString();
    if (depth >= 8) return '[deep]';
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    try {
      if (Array.isArray(value)) return value.slice(0, 50).map((v) => walk(v, depth + 1));
      const proto = Object.getPrototypeOf(value) as unknown;
      if (proto !== Object.prototype && proto !== null) return '[unsupported]';
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value).slice(0, 50)) {
        if (SECRET_NAME.test(key)) {
          out[key] = '[hidden]';
          continue;
        }
        try {
          out[key] = walk((value as Record<string, unknown>)[key], depth + 1);
        } catch {
          out[key] = '[unreadable]';
        }
      }
      return out;
    } finally {
      seen.delete(value);
    }
  };
  try {
    return (JSON.stringify(walk(input, 0)) ?? '').slice(0, 500);
  } catch {
    return '[unreadable]';
  }
}

const AUDIT_OUTCOMES: AuditOutcome[] = ['ok', 'proposal', 'denied', 'error', 'approved', 'rejected', 'undone'];
const auditText = (v: unknown, max: number): string =>
  (typeof v === 'string' ? v : String(v ?? '')).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, max);

export async function recordAudit(
  conn: DatabaseConnection,
  e: { user: { id: string; username: string }; via: string; tool: string; input?: unknown; outcome: AuditOutcome; detail?: string; proposalId?: string }
): Promise<void> {
  const sql = await aiTables(conn);
  const input = e.input === undefined ? null : summariseInput(e.input);
  await sql.run(
    'INSERT INTO mayo_ai_audit (id, created_at, user_id, username, via, tool, input_summary, outcome, detail, proposal_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      randomUUID(),
      new Date().toISOString(),
      auditText(e.user?.id, 64),
      auditText(e.user?.username, 255) || null,
      auditText(e.via, 20),
      auditText(e.tool, 100),
      input,
      AUDIT_OUTCOMES.includes(e.outcome) ? e.outcome : 'error',
      e.detail === undefined ? null : auditText(e.detail, 1000),
      e.proposalId === undefined ? null : auditText(e.proposalId, 64),
    ]
  );
  // #174: fold into the global tamper-evident audit log (actorType `ai`), so
  // one log shows human and AI actions. Best-effort like other global audit
  // writes; the AI row above stays the detailed record. Input is the same
  // secret-redacted summary, never the raw tool input.
  await recordGlobalAudit(conn.db, {
    actorId: auditText(e.user?.id, 64) || null,
    action: 'ai.tool',
    targetType: 'ai_tool',
    targetId: auditText(e.tool, 100) || null,
    details: {
      actorType: 'ai',
      via: auditText(e.via, 20),
      outcome: AUDIT_OUTCOMES.includes(e.outcome) ? e.outcome : 'error',
      ...(input === null ? {} : { inputSummary: input }),
      ...(e.detail === undefined ? {} : { detail: auditText(e.detail, 1000) }),
      ...(e.proposalId === undefined ? {} : { proposalId: auditText(e.proposalId, 64) }),
    },
  });
}

export async function listAudit(
  conn: DatabaseConnection,
  q: { tool?: string; user?: string; outcome?: string; via?: string; page?: number; limit?: number } = {}
): Promise<{ items: AuditEntry[]; total: number; page: number; limit: number }> {
  const sql = await aiTables(conn);
  const where: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of [['tool', q.tool], ['username', q.user], ['outcome', q.outcome], ['via', q.via]] as const) {
    if (typeof value !== 'string' || !value) continue;
    where.push(`${column} = ?`);
    params.push(value.slice(0, 255));
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50) || 50, 1), 200);
  const page = Math.min(Math.max(Math.trunc(q.page ?? 1) || 1, 1), 100_000);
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
      outcome: AUDIT_OUTCOMES.includes(r.outcome as AuditOutcome) ? (r.outcome as AuditOutcome) : 'error',
      detail: str(r.detail),
      proposalId: str(r.proposal_id),
    })),
    total: Number.isFinite(Number(count?.n)) ? Number(count?.n) : 0,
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
