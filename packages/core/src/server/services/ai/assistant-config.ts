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

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    try {
      return ['http:', 'https:'].includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, 'Base URL must be an http(s) URL.');

const SettingsInput = z.object({
  provider: z.enum(PROVIDERS),
  baseUrl: z.union([httpUrl, z.literal('')]).optional(),
  model: z.string().trim().min(1, 'Model is required.').max(200),
  /** Omit to keep the stored key; '' removes it. */
  apiKey: z.string().trim().max(500).optional(),
  maxSteps: z.coerce.number().int().min(1).max(10).default(6),
  maxTokens: z.coerce.number().int().min(64).max(8192).default(1024),
  timeoutSeconds: z.coerce.number().int().min(5).max(300).default(60),
  rateLimitPerMinute: z.coerce.number().int().min(1).max(120).default(10),
});

async function readStored(conn: DatabaseConnection): Promise<Stored | null> {
  const sql = await aiTables(conn);
  const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'assistant'");
  if (!row) return null;
  try {
    return JSON.parse(String(row.value)) as Stored;
  } catch {
    return null;
  }
}

/** Settings as the admin sees them: no key, only whether there is one and its last 4 characters. */
export async function getAssistantSettings(conn: DatabaseConnection) {
  const s = await readStored(conn);
  const { apiKeyBox, ...rest } = s ?? ({ apiKeyBox: null, keyLast4: null } as Partial<Stored>);
  return {
    configured: Boolean(s),
    settings: s ? (rest as Omit<Stored, 'apiKeyBox'>) : null,
    hasKey: Boolean(apiKeyBox),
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
    keyLast4 = apiKey.slice(-4);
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
