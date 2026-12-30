/**
 * @module services/ai/ai-budget.ts
 * @description Monthly AI budget cap (owner default 2026-12-29): OFF by default
 * (`ai_monthly_budget_tokens` = 0). When a cap is set, the assistant warns at
 * 80% of the month's tokens and stops at 100% — before the provider is called,
 * so a stopped month spends nothing more. The cap counts provider-reported
 * tokens (input + output); providers that report no usage (some local servers)
 * are estimated from text length. Usage lives in `mayo_ai_settings` under
 * `usage:YYYY-MM`, next to the assistant settings; old months are kept.
 */

import { eq } from 'drizzle-orm';
import { schemaFor, type DatabaseConnection } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { ensureAiTables } from './tables.js';
import { inTransaction, type Sql } from '../schema/model-service.js';
import { ToolError } from './tool-registry.js';

export interface AiBudgetState {
  /** Monthly cap in tokens; 0 = no cap. */
  capTokens: number;
  /** Tokens used this calendar month (UTC). */
  usedTokens: number;
  /** used/cap as a whole percent; 0 when there is no cap. */
  percent: number;
  /** True at 80% or more of a set cap. */
  warning: boolean;
  /** True at 100% or more of a set cap: no more provider calls this month. */
  exhausted: boolean;
}

/** Setting value (`ai_monthly_budget_tokens`): 0 (off) unless a positive cap is saved. */
export function parseAiMonthlyBudgetTokens(value: string | undefined | null): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1_000_000_000) : 0;
}

export function aiBudgetState(usedTokens: number, capTokens: number): AiBudgetState {
  const used = Math.max(0, Math.floor(usedTokens));
  const cap = Math.max(0, Math.floor(capTokens));
  return {
    capTokens: cap,
    usedTokens: used,
    percent: cap > 0 ? Math.floor((used / cap) * 100) : 0,
    warning: cap > 0 && used >= cap * 0.8,
    exhausted: cap > 0 && used >= cap,
  };
}

const monthKey = (now: Date): string => `usage:${now.toISOString().slice(0, 7)}`;

async function readCap(conn: DatabaseConnection): Promise<number> {
  const { siteSettings } = schemaFor(conn.db);
  const row = await execGet(
    conn.db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, 'ai_monthly_budget_tokens'))
  );
  return parseAiMonthlyBudgetTokens(row?.value);
}

async function readUsed(conn: DatabaseConnection, now: Date, sqlArg?: Sql): Promise<number> {
  const sql = sqlArg ?? (await ensureAiTables(conn));
  const [row] = await sql.all('SELECT value FROM mayo_ai_settings WHERE name = ?', [monthKey(now)]);
  if (!row) return 0;
  try {
    const parsed = JSON.parse(String(row.value)) as { tokens?: unknown };
    const n = Number(parsed.tokens);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** This month's budget state (cap from Settings, usage from the assistant). */
export async function getAiBudgetStatus(conn: DatabaseConnection, now: Date = new Date()): Promise<AiBudgetState> {
  const [cap, used] = await Promise.all([readCap(conn), readUsed(conn, now)]);
  return aiBudgetState(used, cap);
}

/** Refuses (429 AI_BUDGET_EXCEEDED) when a set cap is already used up. Returns the state otherwise. */
export async function assertAiBudget(conn: DatabaseConnection, now: Date = new Date()): Promise<AiBudgetState> {
  const state = await getAiBudgetStatus(conn, now);
  if (state.exhausted) {
    throw new ToolError(
      'AI_BUDGET_EXCEEDED',
      `The monthly AI budget is used up (${state.usedTokens} of ${state.capTokens} tokens). Raise or remove the cap in Admin → Settings, or wait for next month.`,
      429
    );
  }
  return state;
}

/** Adds one provider call's tokens to this month and returns the new state. */
export async function recordAiUsage(conn: DatabaseConnection, tokens: number, now: Date = new Date()): Promise<AiBudgetState> {
  const add = Math.max(0, Math.floor(tokens));
  if (add > 0) {
    await ensureAiTables(conn);
    // Read + delete + insert in one transaction: concurrent calls cannot
    // interleave (lost increments, UNIQUE-constraint failures) and a crash
    // between delete and insert cannot wipe the month's usage.
    await inTransaction(conn, async (tx) => {
      const used = (await readUsed(conn, now, tx)) + add;
      await tx.run('DELETE FROM mayo_ai_settings WHERE name = ?', [monthKey(now)]);
      await tx.run('INSERT INTO mayo_ai_settings (name, value) VALUES (?, ?)', [
        monthKey(now),
        JSON.stringify({ tokens: used, updatedAt: now.toISOString() }),
      ]);
    });
  }
  return getAiBudgetStatus(conn, now);
}

/**
 * Tokens for one provider response: the reported usage when present
 * (OpenAI `usage.total_tokens`, Anthropic `usage.input_tokens + output_tokens`),
 * else a rough text estimate (~4 characters per token) so local providers
 * without usage still count against a set cap.
 */
export function usageTokens(data: Record<string, unknown>, fallbackText: string): number {
  const usage = (data.usage ?? {}) as Record<string, unknown>;
  const total = Number(usage.total_tokens);
  if (Number.isFinite(total) && total > 0) return Math.floor(total);
  const input = Number(usage.input_tokens);
  const output = Number(usage.output_tokens);
  if (Number.isFinite(input) || Number.isFinite(output)) {
    return Math.max(0, Math.floor((Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0)));
  }
  const prompt = Number(usage.prompt_tokens);
  const completion = Number(usage.completion_tokens);
  if (Number.isFinite(prompt) || Number.isFinite(completion)) {
    return Math.max(0, Math.floor((Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0)));
  }
  return Math.ceil(fallbackText.length / 4);
}
