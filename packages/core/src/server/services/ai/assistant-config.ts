/**
 * @module services/ai/assistant-config.ts
 * @description Settings of the built-in AI assistant (bring your own key): provider format, base URL,
 * model, limits and the API key, encrypted with `secret-box.ts`. The key is never returned: callers
 * get `keyLast4` only.
 */

import { z } from 'zod';
import type { DatabaseConnection } from '../../db/client.js';
import { aiTables } from './proposals.js';
import { decryptSecret, encryptSecret, secretKeyConfigured } from './secret-box.js';
import { ToolError } from './tool-registry.js';

export const PROVIDERS = ['openai', 'anthropic'] as const;
export type Provider = (typeof PROVIDERS)[number];

/** Base URLs used when none is set: OpenAI-compatible `…/v1` (append `/chat/completions`) and Anthropic `…` (append `/v1/messages`). */
export const DEFAULT_BASE_URL: Record<Provider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
};

export interface AssistantSettings {
  provider: Provider;
  baseUrl: string;
  model: string;
  maxSteps: number;
  maxTokens: number;
  timeoutSeconds: number;
  rateLimitPerMinute: number;
}

interface Stored extends AssistantSettings {
  apiKeyBox: string | null;
  keyLast4: string | null;
}

const isHttpUrl = (v: string): boolean => {
  try {
    const url = new URL(v);
    // No credentials (they would travel to the provider), no query/fragment (the path is appended to).
    return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
};

const httpUrl = z.string().trim().max(500).refine(isHttpUrl, 'Base URL must be an http(s) URL with no user name, password, query or fragment.');

const noControls = (v: string) => !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\ufeff]/.test(v);

/** A whole number, or its plain decimal text: `true`, `0x3` and `1e2` are damaged, not guessed. */
const intField = (min: number, max: number, fallback: number) =>
  z
    .union([z.number().int().min(min).max(max), z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max))])
    .default(fallback);

const SettingsInput = z
  .object({
    provider: z.enum(PROVIDERS),
    baseUrl: z.union([httpUrl, z.literal('')]).optional(),
    model: z.string().trim().min(1, 'Model is required.').max(200).refine(noControls, 'Model must be plain text.'),
    /** Omit to keep the stored key; '' removes it. */
    apiKey: z
      .string()
      .trim()
      .max(500)
      .refine((v) => !/\s/.test(v) && noControls(v), 'API key must not contain spaces.')
      .optional(),
    maxSteps: intField(1, 10, 6),
    maxTokens: intField(64, 8192, 1024),
    timeoutSeconds: intField(5, 300, 60),
    rateLimitPerMinute: intField(1, 120, 10),
  })
  .strict();

/**
 * The stored row, validated field by field. Extra fields are dropped (never echoed back), a missing
 * limit takes its default, and any damaged value means "not configured" instead of being trusted.
 */
function validateStored(raw: unknown): Stored | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!PROVIDERS.includes(r.provider as Provider)) return null;
  if (typeof r.baseUrl !== 'string' || r.baseUrl.length > 500 || !isHttpUrl(r.baseUrl)) return null;
  if (typeof r.model !== 'string' || !r.model.trim() || r.model.length > 200 || !noControls(r.model)) return null;
  const limit = (v: unknown, min: number, max: number, fallback: number): number | null =>
    v === undefined ? fallback : typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null;
  const maxSteps = limit(r.maxSteps, 1, 10, 6);
  const maxTokens = limit(r.maxTokens, 64, 8192, 1024);
  const timeoutSeconds = limit(r.timeoutSeconds, 5, 300, 60);
  const rateLimitPerMinute = limit(r.rateLimitPerMinute, 1, 120, 10);
  if (maxSteps === null || maxTokens === null || timeoutSeconds === null || rateLimitPerMinute === null) return null;
  if (r.apiKeyBox !== null && r.apiKeyBox !== undefined && typeof r.apiKeyBox !== 'string') return null;
  return {
    provider: r.provider as Provider,
    baseUrl: r.baseUrl.replace(/\/+$/, ''),
    model: r.model,
    maxSteps,
    maxTokens,
    timeoutSeconds,
    rateLimitPerMinute,
    apiKeyBox: typeof r.apiKeyBox === 'string' && r.apiKeyBox ? r.apiKeyBox : null,
    keyLast4: typeof r.keyLast4 === 'string' && r.keyLast4.length === 4 ? r.keyLast4 : null,
  };
}

async function readStored(conn: DatabaseConnection): Promise<Stored | null> {
  const sql = await aiTables(conn);
  const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'assistant'");
  if (!row) return null;
  try {
    return validateStored(JSON.parse(String(row.value)) as unknown);
  } catch {
    return null;
  }
}

/** Settings as the admin sees them: no key, only whether there is one and its last 4 characters. */
export async function getAssistantSettings(conn: DatabaseConnection) {
  const s = await readStored(conn);
  return {
    configured: Boolean(s),
    settings: s
      ? {
          provider: s.provider,
          baseUrl: s.baseUrl,
          model: s.model,
          maxSteps: s.maxSteps,
          maxTokens: s.maxTokens,
          timeoutSeconds: s.timeoutSeconds,
          rateLimitPerMinute: s.rateLimitPerMinute,
          keyLast4: s.keyLast4,
        }
      : null,
    hasKey: Boolean(s?.apiKeyBox),
    secretKeyConfigured: secretKeyConfigured(),
  };
}

export async function setAssistantSettings(conn: DatabaseConnection, input: unknown) {
  const parsed = SettingsInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ToolError('VALIDATION_ERROR', `${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'invalid'}`, 400);
  }
  const { apiKey, baseUrl, ...rest } = parsed.data;
  const prev = await readStored(conn);
  const nextBaseUrl = (baseUrl || DEFAULT_BASE_URL[rest.provider]).replace(/\/+$/, '');
  // The stored key belongs to the service it was entered for. A new provider or address must not receive it: the
  // person changing the address may not be the one who knows the key. It has to be entered again.
  const sameService = prev !== null && prev.provider === rest.provider && new URL(prev.baseUrl).origin === new URL(nextBaseUrl).origin;
  let apiKeyBox = sameService ? prev.apiKeyBox : null;
  let keyLast4 = sameService ? prev.keyLast4 : null;
  if (apiKey === '') {
    apiKeyBox = null;
    keyLast4 = null;
  } else if (apiKey !== undefined) {
    apiKeyBox = encryptSecret(apiKey); // throws a clear 503 when MAYO_SECRET_KEY is missing
    // A short key's last four would be most or all of it: only show them for a longer key.
    keyLast4 = apiKey.length > 8 ? apiKey.slice(-4) : null;
  }
  const stored: Stored = { ...rest, baseUrl: nextBaseUrl, apiKeyBox, keyLast4 };
  const sql = await aiTables(conn);
  await sql.run("DELETE FROM mayo_ai_settings WHERE name = 'assistant'");
  await sql.run("INSERT INTO mayo_ai_settings (name, value) VALUES ('assistant', ?)", [JSON.stringify(stored)]);
  return getAssistantSettings(conn);
}

/** Server-only: the settings with the decrypted key (null when none is stored, e.g. a local server). */
export async function loadAssistantRuntime(conn: DatabaseConnection): Promise<AssistantSettings & { apiKey: string | null }> {
  const s = await readStored(conn);
  if (!s) throw new ToolError('ASSISTANT_NOT_CONFIGURED', 'The AI assistant is not set up yet (Admin → AI Policy & Log → Assistant).', 409);
  const { apiKeyBox, keyLast4: _last4, ...settings } = s;
  return { ...settings, apiKey: apiKeyBox ? decryptSecret(apiKeyBox) : null };
}

/** For a startup check: a key is stored but MAYO_SECRET_KEY is missing. */
export async function assistantKeyWithoutSecret(conn: DatabaseConnection): Promise<boolean> {
  return Boolean((await readStored(conn))?.apiKeyBox) && !secretKeyConfigured();
}
