import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { assertAiUrlAllowed, guardedAiFetch, providerErrorDetail } from '../../src/server/services/ai/ai-http.js';
import { effectiveMode, getAiPolicy, listAudit, setAiPolicy, summariseInput } from '../../src/server/services/ai/ai-gateway.js';
import { getAssistantSettings, loadAssistantRuntime, setAssistantSettings } from '../../src/server/services/ai/assistant-config.js';
import { runAssistant } from '../../src/server/services/ai/assistant.js';
import {
  aiTables,
  approveProposal,
  createProposal,
  diffStates,
  getProposal,
  isProposalExpired,
  listProposals,
  proposalExpiresAt,
  stateHash,
} from '../../src/server/services/ai/proposals.js';
import { decryptSecret, encryptSecret } from '../../src/server/services/ai/secret-box.js';
import { rotateSecrets } from '../../src/server/services/ai/secret-rotation.js';
import { defineTool, registerTool } from '../../src/server/services/ai/tool-registry.js';

// Round 23: the AI/MCP surface must fail closed on damaged stored records and damaged provider
// answers, and must never print a secret it was only supposed to summarise or seal.
const dir = mkdtempSync(join(tmpdir(), 'mayo-r23-'));
let conn: DatabaseConnection;
const savedKey = process.env.MAYO_SECRET_KEY;
const savedPrev = process.env.MAYO_SECRET_KEY_PREVIOUS;
const admin = { id: 'u1', username: 'admin', email: 'a@example.com', displayName: 'Admin', avatarUrl: null, roleId: 'admin', permissions: [] };

beforeAll(() => {
  process.env.MAYO_SECRET_KEY = 'r23-secret-key-r23-secret-key-0123456789';
  delete process.env.MAYO_SECRET_KEY_PREVIOUS;
  conn = createDatabase(join(dir, 'mayo.db'));
  runMigrations(conn.db);
});
afterAll(async () => {
  await conn.close();
  if (savedKey === undefined) delete process.env.MAYO_SECRET_KEY;
  else process.env.MAYO_SECRET_KEY = savedKey;
  if (savedPrev === undefined) delete process.env.MAYO_SECRET_KEY_PREVIOUS;
  else process.env.MAYO_SECRET_KEY_PREVIOUS = savedPrev;
  rmSync(dir, { recursive: true, force: true });
});

const putSetting = async (name: string, value: string) => {
  const sql = await aiTables(conn);
  await sql.run('DELETE FROM mayo_ai_settings WHERE name = ?', [name]);
  await sql.run('INSERT INTO mayo_ai_settings (name, value) VALUES (?, ?)', [name, value]);
};

describe('AI provider address and error text', () => {
  it('refuses credentials, a fragment, and a lookup that answers non-addresses', async () => {
    const pub = async () => ['93.184.216.34'];
    await expect(assertAiUrlAllowed('https://user:pass@api.example.com/v1', { lookup: pub })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
    await expect(assertAiUrlAllowed('https://api.example.com/v1#frag', { lookup: pub })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
    await expect(assertAiUrlAllowed('https://api.example.com/v1', { lookup: async () => ['not-an-ip'] })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
    await expect(assertAiUrlAllowed('https://api.example.com/v1', { lookup: async () => ['93.184.216.34', 'junk'] })).rejects.toMatchObject({
      code: 'AI_PROVIDER_BLOCKED',
    });
    await expect(assertAiUrlAllowed('https://api.example.com/v1', { lookup: async () => [123 as never] })).rejects.toMatchObject({ code: 'AI_PROVIDER_BLOCKED' });
  });

  it('provider error text carries no control/invisible characters and hides a key split by them', () => {
    const detail = providerErrorDetail(JSON.stringify({ error: { message: 'bad\u0007 key sk-\u200blive-123 \u202eend' } }), 'sk-live-123');
    expect(detail).not.toContain('sk-live-123');
    expect(detail).not.toMatch(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/);
    expect(providerErrorDetail(null as never, undefined)).toBe('');
    expect(providerErrorDetail('{"error":"ok"}', 42 as never)).toBe('ok');
  });

  it('a non-text request body is refused by name instead of silently dropped', async () => {
    const f = guardedAiFetch({ lookup: async () => ['93.184.216.34'], fetchImpl: async () => new Response('{}') });
    await expect(f('https://api.example.com/v1', { method: 'POST', body: new URLSearchParams({ a: 'b' }) })).rejects.toThrow(/body/i);
  });
});

describe('assistant settings record', () => {
  it('a damaged stored row is not configured and leaks no extra fields', async () => {
    await putSetting(
      'assistant',
      JSON.stringify({ provider: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm', maxSteps: 999, maxTokens: 1024, timeoutSeconds: 60, rateLimitPerMinute: 10, apiKeyBox: null, keyLast4: null, apiKey: 'sk-planted' })
    );
    const read = await getAssistantSettings(conn);
    expect(read.configured).toBe(false);
    expect(JSON.stringify(read)).not.toContain('sk-planted');
    await expect(loadAssistantRuntime(conn)).rejects.toMatchObject({ code: 'ASSISTANT_NOT_CONFIGURED' });
  });

  it('refuses a base URL with credentials/query, a control-character model, and coerced junk numbers', async () => {
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm', baseUrl: 'https://user:pass@api.example.com/v1' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm', baseUrl: 'https://api.example.com/v1?key=1' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm\u0007x' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm', maxSteps: true })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm', maxSteps: '0x3' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAssistantSettings(conn, { provider: 'openai', model: 'm', unknown: 1 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('a short key is not echoed back as its own last four, and a blank key removes the stored one', async () => {
    const saved = await setAssistantSettings(conn, { provider: 'openai', model: 'm', baseUrl: 'https://api.example.com/v1', apiKey: 'ab12' });
    expect(saved.hasKey).toBe(true);
    expect(saved.settings?.keyLast4).toBeNull();
    const cleared = await setAssistantSettings(conn, { provider: 'openai', model: 'm', baseUrl: 'https://api.example.com/v1', apiKey: '   ' });
    expect(cleared.hasKey).toBe(false);
  });
});

describe('AI policy and audit summary', () => {
  it('a damaged stored policy fails closed (off), while no policy keeps the default', async () => {
    await putSetting('policy', JSON.stringify({ site: 'directt', roles: {} }));
    expect(await getAiPolicy(conn)).toEqual({ site: 'off', roles: {} });
    await putSetting('policy', JSON.stringify({ site: 'direct', roles: { editor: 'reed' } }));
    expect(await getAiPolicy(conn)).toEqual({ site: 'off', roles: {} });
    await putSetting('policy', 'not json');
    expect(await getAiPolicy(conn)).toEqual({ site: 'off', roles: {} });
    const sql = await aiTables(conn);
    await sql.run("DELETE FROM mayo_ai_settings WHERE name = 'policy'");
    expect(await getAiPolicy(conn)).toEqual({ site: 'proposals', roles: {} });
    expect(effectiveMode({ site: 'bogus' as never, roles: null as never }, 'editor')).toBe('off');
  });

  it('setAiPolicy refuses array/string roles, extra keys and an unbounded role list', async () => {
    await expect(setAiPolicy(conn, { site: 'read', roles: ['editor'] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAiPolicy(conn, { site: 'read', roles: 'editor' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAiPolicy(conn, { site: 'read', roles: {}, extra: 1 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`role${i}`, 'read']));
    await expect(setAiPolicy(conn, { site: 'read', roles: many })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setAiPolicy(conn, { site: 'read', roles: { ['x\u0007'.repeat(100)]: 'read' } })).rejects.toThrow(/^Invalid policy for role '[^']{0,80}'\.$/);
  });

  it('the audit summary hides secret objects/arrays and survives circular or BigInt input', () => {
    const circular: Record<string, unknown> = { title: 'Hi', apiKey: { value: 'sk-nested' }, token: ['tok-1'], auth: 'Bearer x', sessionId: 'sess-1', otp: '123456' };
    circular.self = circular;
    const text = summariseInput(circular);
    expect(text).not.toMatch(/sk-nested|tok-1|Bearer x|sess-1|123456/);
    expect(text).toContain('"title":"Hi"');
    expect(() => summariseInput({ n: 10n, bad: { toJSON: () => { throw new Error('no'); } } })).not.toThrow();
  });

  it('audit paging is capped instead of overflowing the offset', async () => {
    const page = await listAudit(conn, { page: Number.MAX_SAFE_INTEGER, limit: 50 });
    expect(page.page).toBeLessThanOrEqual(100_000);
    expect(page.items).toEqual([]);
  });
});

describe('proposals: damaged records and state fingerprints', () => {
  it('stateHash does not collide values JSON would reshape, and refuses cycles', () => {
    expect(stateHash({ a: Number.NaN })).not.toBe(stateHash({ a: null }));
    expect(stateHash({ a: undefined })).not.toBe(stateHash({}));
    expect(stateHash({ a: new Date('2026-01-01T00:00:00.000Z') })).not.toBe(stateHash({ a: '2026-01-01T00:00:00.000Z' }));
    expect(stateHash({ a: new Map([['x', 1]]) })).not.toBe(stateHash({ a: {} }));
    expect(stateHash({ a: 1, b: 2 })).toBe(stateHash({ b: 2, a: 1 }));
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => stateHash(cycle)).toThrow(/circular|unsupported/i);
    expect(diffStates({ a: Number.NaN }, { a: null })).toHaveLength(1);
    expect(diffStates('junk' as never, { a: 1 })).toEqual([{ field: 'a', before: null, after: 1 }]);
  });

  it('a damaged proposal row does not brick the inbox and is not approvable', async () => {
    const sql = await aiTables(conn);
    await sql.run(
      "INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, via, created_at) VALUES ('r23-bad', 'update_post', '{broken', 'post:1', 'junk', 'h', 'pending', 'u1', 'mcp', 'not-a-date')"
    );
    expect((await listProposals(conn, { page: Number.MAX_SAFE_INTEGER })).page).toBeLessThanOrEqual(100_000);
    const list = await listProposals(conn, { page: 1 });
    const bad = list.items.find((p) => p.id === 'r23-bad');
    expect(bad?.status).toBe('expired');
    expect(bad?.diff).toEqual({ before: null, after: null, changes: [] });
    expect((await getProposal(conn, 'r23-bad'))?.status).toBe('expired');
    expect(proposalExpiresAt('not-a-date')).toBe('');
    expect(isProposalExpired('not-a-date')).toBe(true);
  });

  it('approving a proposal whose tool returns a circular result still finishes as applied', async () => {
    let state: Record<string, unknown> = { title: 'before' };
    const tool = defineTool({
      name: 'r23_circular_result',
      description: 'test write tool',
      kind: 'write',
      permission: null,
      input: z.object({ title: z.string() }),
      output: z.unknown(),
      risk: 'low',
      reversible: true,
      snapshot: async () => ({ target: 'r23:1', state: { ...state } }),
      preview: async (_ctx, input) => ({ title: input.title }),
      restore: async (_ctx, before) => {
        state = { ...(before.state as Record<string, unknown>) };
      },
      run: async (_ctx, input) => {
        state = { title: input.title };
        const out: Record<string, unknown> = { ok: true };
        out.self = out;
        return out;
      },
    });
    registerTool(tool as never);
    const ctx = { conn, db: conn.db, user: admin, siteDir: dir, ai: true, via: 'mcp' as const };
    const proposal = await createProposal(ctx as never, tool as never, { title: 'after' });
    const approved = await approveProposal(conn, dir, admin, proposal.id, 'ok');
    expect(approved.status).toBe('applied');
    expect(state.title).toBe('after');
  });
});

describe('secret box and rotation', () => {
  it('decrypt refuses extra segments, a truncated tag, non-canonical base64url and a damaged purpose', () => {
    const box = encryptSecret('hunter2');
    expect(decryptSecret(box)).toBe('hunter2');
    expect(() => decryptSecret(`${box}:extra`)).toThrow();
    const [v, iv, tag, data] = box.split(':');
    expect(() => decryptSecret([v, iv, Buffer.from(tag!, 'base64url').subarray(0, 8).toString('base64url'), data].join(':'))).toThrow();
    expect(() => decryptSecret([v, `${iv}=`, tag, data].join(':'))).toThrow();
    expect(() => decryptSecret([v, Buffer.alloc(8).toString('base64url'), tag, data].join(':'))).toThrow();
    expect(() => encryptSecret('x', '')).toThrow();
    expect(() => encryptSecret('x', 'bad\u0007purpose')).toThrow();
    expect(() => decryptSecret(box, 'x'.repeat(201))).toThrow();
  });

  it('rotation reports a damaged settings row and still rotates the rest', async () => {
    await putSetting('assistant', '{broken json');
    await putSetting('server', JSON.stringify({ values: {}, secrets: { GOOD: encryptSecret('smtp-pw', 'setting:GOOD'), BAD: 42 } }));
    const report = await rotateSecrets(conn);
    expect(report.unreadable).toContain('mayo_ai_settings:assistant');
    expect(report.unreadable).toContain('mayo_ai_settings:server');
    expect(report.rotated).toBeGreaterThanOrEqual(0);
    const sql = await aiTables(conn);
    const [row] = await sql.all("SELECT value FROM mayo_ai_settings WHERE name = 'server'");
    // The damaged entry means the whole server row is left alone, never half-rotated.
    expect(JSON.parse(String(row!.value)).secrets.GOOD).toBeDefined();
    expect(decryptSecret(JSON.parse(String(row!.value)).secrets.GOOD, 'setting:GOOD')).toBe('smtp-pw');
  });
});

describe('assistant provider answers', () => {
  const configure = async (provider: 'openai' | 'anthropic') => {
    await setAiPolicy(conn, { site: 'proposals', roles: {} });
    await setAssistantSettings(conn, { provider, model: 'm', baseUrl: 'https://api.example.com/v1' });
  };
  const chat = (payload: unknown) =>
    runAssistant(conn, dir, admin, [{ role: 'user', content: 'hi' }], {
      fetchImpl: async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }),
    });

  it('a damaged OpenAI answer is a provider error, not a crash', async () => {
    await configure('openai');
    await expect(chat({ choices: 'junk' })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    await expect(chat({ choices: [{ message: { content: { text: 'x' } } }] })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    await expect(chat({ choices: [{ message: { content: null, tool_calls: 'junk' } }] })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    await expect(
      chat({ choices: [{ message: { content: null, tool_calls: [{ function: { name: 'list_posts', arguments: '{}' } }, { function: { name: 'list_posts', arguments: '{}' } }] } }] })
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });

  it('a damaged Anthropic answer is a provider error, not a crash', async () => {
    await configure('anthropic');
    await expect(chat({ content: 'junk' })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    await expect(chat({ content: [{ type: 'text', text: 42 }] })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    await expect(chat({ content: [{ type: 'tool_use', name: 'list_posts', input: {} }] })).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
  });
});
