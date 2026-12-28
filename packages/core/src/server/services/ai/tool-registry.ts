/**
 * @module services/ai/tool-registry.ts
 * @description One registry of typed AI tools (zod input/output schemas, required permission, read or
 * write, description). MCP (`/api/v1/mcp`), REST (`/api/v1/ai/tools`), the CLI (`mayo ai:tool`) and
 * the admin all list and call tools through this module, so a tool behaves the same everywhere.
 */

import { z } from 'zod';
import type { DatabaseConnection, MayoDB } from '../../db/client.js';
import type { AuthenticatedUser } from '../auth/auth-service.js';

export type ToolVia = 'mcp' | 'rest' | 'cli' | 'admin' | 'assistant';

export interface ToolContext {
  conn: DatabaseConnection;
  /** The database handle to use (a transaction while a proposal is applied). */
  db: MayoDB;
  user: AuthenticatedUser;
  siteDir: string;
  /** True for AI clients (MCP, `X-Mayo-AI`, AI application passwords, `mayo ai:tool --ai`). */
  ai: boolean;
  via: ToolVia;
}

export class ToolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 400,
    /** Access refused before the tool ran (MCP answers with a JSON-RPC error instead of `isError`). */
    public readonly guard = false,
    /** Field-level validation details (`[{ path, message }]`), sent as `error.details` over REST. */
    public readonly details?: Array<{ path: string; message: string }>
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/** Current state of what a write tool changes: used for proposal diffs, stale checks and undo. */
export interface ToolTarget {
  /** e.g. `post:<id>`, `post:new`, `settings`, `model:<slug>` */
  target: string;
  /** null when the thing does not exist (yet). */
  state: Record<string, unknown> | null;
}

export interface AiTool<I extends z.ZodType = z.ZodType, O = unknown> {
  name: string;
  description: string;
  kind: 'read' | 'write';
  /** The permission the tool needs, for docs and listings (`null`: any signed-in user; finer rules in `deny`/`check`). */
  permission: string | null;
  input: I;
  output: z.ZodType<O>;
  /** Hand-written JSON schema (kept for tools whose MCP schema existed before the registry). */
  inputSchema?: Record<string, unknown>;
  /** Whole-tool access check; returns the refusal message. */
  deny?: (ctx: ToolContext) => string | null;
  /** Output contains site content (titles, bodies, names) that an AI must treat as data. */
  siteContent?: boolean;
  /**
   * Write tools: allowed without review under the "direct writes for low-risk tools" AI policy. A function
   * decides per call, so that the same tool can write a draft at once and ask before touching the live site.
   */
  lowRisk?: boolean | ((ctx: ToolContext, input: never) => boolean | Promise<boolean>);
  /** Human title for MCP clients. */
  title?: string;
  /** Write tools: blast radius. Required for write tools; reads are always `low`. */
  risk?: 'low' | 'medium' | 'high';
  /** Write tools: true when `restore` fully undoes the change. Required for write tools. */
  reversible?: boolean;
  /** Write tools: running the same input twice leaves the same state (MCP `idempotentHint`). */
  idempotent?: boolean;
  /** Write tools: a full database backup before a proposal is applied (schema changes); otherwise a record snapshot. */
  backup?: 'snapshot' | 'full';
  /** Write tools: false when the write cannot share one transaction (schema DDL on MySQL). */
  transactional?: boolean;
  /** Write tools: permission and validation checks of `run`, without writing. */
  check?: (ctx: ToolContext, input: z.output<I>) => Promise<void>;
  /** Write tools: the target's current state (pass the run output to find a created record). */
  snapshot?: (ctx: ToolContext, input: z.output<I>, output?: O) => Promise<ToolTarget>;
  /** Write tools: the state the input would produce (for the proposal diff). */
  preview?: (ctx: ToolContext, input: z.output<I>, before: ToolTarget) => Promise<Record<string, unknown> | null>;
  /** Write tools: put back `before` (undo). */
  restore?: (ctx: ToolContext, before: ToolTarget, output: O) => Promise<void>;
  run: (ctx: ToolContext, input: z.output<I>) => Promise<O>;
}

const registry = new Map<string, AiTool>();

export function defineTool<I extends z.ZodType, O>(tool: AiTool<I, O>): AiTool<I, O> {
  return tool;
}

export function registerTool(tool: AiTool<z.ZodType, unknown>): void {
  if (registry.has(tool.name)) throw new Error(`AI tool '${tool.name}' is already registered.`);
  if (tool.kind === 'write') {
    if (!tool.risk || typeof tool.reversible !== 'boolean') throw new Error(`AI write tool '${tool.name}' must declare risk and reversible.`);
    if (!tool.snapshot || !tool.restore) throw new Error(`AI write tool '${tool.name}' must ship a snapshot and a restore (undo).`);
  }
  registry.set(tool.name, tool);
}

export function listTools(): AiTool[] {
  return [...registry.values()];
}

export function getTool(name: string): AiTool | undefined {
  return registry.get(name);
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  try {
    const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    return rest;
  } catch {
    return { type: 'object' };
  }
}

export function toolInputSchema(tool: AiTool): Record<string, unknown> {
  return tool.inputSchema ?? jsonSchema(tool.input);
}

export function toolRisk(tool: AiTool): 'low' | 'medium' | 'high' {
  return tool.kind === 'read' ? 'low' : (tool.risk ?? 'high');
}

/** MCP tool annotations (spec 2025-03-26): hints for clients, never a security boundary. */
export function toolAnnotations(tool: AiTool) {
  const read = tool.kind === 'read';
  return {
    title: tool.title ?? tool.name,
    readOnlyHint: read,
    destructiveHint: !read && (toolRisk(tool) === 'high' || tool.reversible === false),
    idempotentHint: read || Boolean(tool.idempotent),
    openWorldHint: false,
  };
}

/** Public description of a tool (REST listing, CLI, admin, site context). */
export function describeTool(tool: AiTool) {
  return {
    name: tool.name,
    description: tool.description,
    kind: tool.kind,
    permission: tool.permission,
    risk: toolRisk(tool),
    reversible: tool.kind === 'read' ? true : Boolean(tool.reversible),
    annotations: toolAnnotations(tool),
    ...(tool.kind === 'write' ? { lowRisk: Boolean(tool.lowRisk), backup: tool.backup ?? 'snapshot' } : {}),
    inputSchema: toolInputSchema(tool),
    outputSchema: jsonSchema(tool.output),
  };
}

export function userHas(user: AuthenticatedUser, perm: string): boolean {
  return user.roleId === 'super-admin' || user.permissions.includes(perm);
}

/** Whole-site views (drafts, all media, settings) are for editors and up, not subscribers. */
export function canViewWholeSiteUser(user: AuthenticatedUser): boolean {
  return ['super-admin', 'admin', 'editor'].includes(user.roleId) || userHas(user, 'settings:manage');
}

/** Finds the tool, runs its access check and parses the input. */
export function prepareTool(ctx: ToolContext, name: string, rawInput: unknown): { tool: AiTool; input: unknown } {
  const tool = registry.get(name);
  if (!tool) throw new ToolError('UNKNOWN_TOOL', `Unknown tool: ${name}`, 404, true);
  const refusal = tool.deny?.(ctx);
  if (refusal) throw new ToolError('FORBIDDEN', refusal, 403, true);
  // A misspelled argument would be dropped in silence (an empty post instead of an error).
  const known = Object.keys((toolInputSchema(tool).properties as object | undefined) ?? {});
  const accepted = new Set([...known, ...Object.keys((jsonSchema(tool.input).properties as object | undefined) ?? {})]);
  const unknown = rawInput && typeof rawInput === 'object' ? Object.keys(rawInput).filter((k) => !accepted.has(k)) : [];
  if (unknown.length > 0) {
    throw new ToolError('VALIDATION_ERROR', `Unknown argument ${unknown.map((k) => `"${k.slice(0, 60)}"`).join(', ')}. ${tool.name} takes: ${known.join(', ') || 'no arguments'}.`, 400);
  }
  const parsed = tool.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ToolError('VALIDATION_ERROR', `Invalid input${issue?.path.length ? ` (${issue.path.join('.')})` : ''}: ${issue?.message ?? 'invalid'}`, 400);
  }
  return { tool, input: parsed.data };
}

/** Runs a tool directly (no AI policy). */
export async function runTool(ctx: ToolContext, name: string, rawInput: unknown): Promise<unknown> {
  const { tool, input } = prepareTool(ctx, name, rawInput);
  return tool.run(ctx, input);
}
