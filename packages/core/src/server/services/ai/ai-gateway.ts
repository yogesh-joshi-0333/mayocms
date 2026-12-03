/**
 * @module services/ai/ai-gateway.ts
 * @description The one entry for tool calls from MCP, REST and the CLI. For AI clients it applies
 * the AI policy (per site and per role) and turns write tools into proposals unless the policy
 * allows a direct write of a low-risk tool.
 */

import type { DatabaseConnection } from '../../db/client.js';
import { aiTables, createProposal, type Proposal } from './proposals.js';
import { prepareTool, ToolError, type ToolContext } from './tool-registry.js';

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
  proposal: Pick<Proposal, 'id' | 'status' | 'tool' | 'target' | 'diff'>;
  message: string;
}

/** Runs a tool for MCP, REST or the CLI. AI clients go through the AI policy and proposals. */
export async function invokeTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<unknown> {
  const { tool, input } = prepareTool(ctx, name, rawInput);
  if (!ctx.ai) return tool.run(ctx, input);

  const mode = effectiveMode(await getAiPolicy(ctx.conn), ctx.user.roleId);
  if (mode === 'off') throw new ToolError('AI_DISABLED', 'AI tools are turned off for this site or your role (Admin → AI → Policy).', 403, true);
  if (tool.kind === 'read') return tool.run(ctx, input);
  if (mode === 'read') throw new ToolError('AI_READ_ONLY', 'The AI policy allows read tools only (Admin → AI → Policy).', 403, true);
  if (mode === 'direct' && tool.lowRisk) return tool.run(ctx, input);

  const p = await createProposal(ctx, tool, input);
  const result: ProposalResult = {
    proposal: { id: p.id, status: p.status, tool: p.tool, target: p.target, diff: p.diff },
    message: `Nothing was changed yet: proposal ${p.id} waits for a human to approve it in Admin → AI Proposals.`,
  };
  return result;
}
