import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { aiTables } from '../../src/server/services/ai/proposals.js';
import { runCli } from '../../src/server/cli.js';

/** Phase 10 (#172 AI limits/proposal expiry, #173 MCP resources/prompts/origin/version/CLI). */
describe('AI rate limits, proposal cap and expiry, MCP resources and prompts', () => {
  let server: Server;
  let baseUrl: string;
  let dir: string;
  const auth: Record<string, Record<string, string>> = {};
  const mail: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, daily: process.env.AI_RATE_LIMIT_DAILY_MAX };

  const send = async (who: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth[who] ?? {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    return { status: res.status, headers: res.headers, json: json as { success?: boolean; data?: unknown; error?: { code: string; message: string }; result?: Record<string, unknown> } };
  };
  const rpc = (who: string, method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    send(who, 'POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method, params }, extra);
  const login = async (who: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: who, password: 'Password123!' }),
    });
    auth[who] = { Cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '' };
  };
  const addUser = async (username: string, roleId: string) => {
    await send('admin', 'POST', '/api/v1/users', { username, email: `${username}@example.com`, displayName: username, password: 'Password123!', roleId });
    await login(username);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-ai-phase10-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    setMailTransport(async (msg) => {
      mail.push(msg);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Phase10 Site', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' });
    await login('admin');
    await addUser('editor1', 'editor');
    await addUser('sub1', 'subscriber');
    await addUser('rate1', 'editor');
    await addUser('daily1', 'editor');
  });

  afterAll(async () => {
    setMailTransport(null);
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    if (prev.daily === undefined) delete process.env.AI_RATE_LIMIT_DAILY_MAX;
    else process.env.AI_RATE_LIMIT_DAILY_MAX = prev.daily;
    loadEnvConfig(true);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('MCP serverInfo carries the real package version', async () => {
    const version = (JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string }).version;
    const init = await rpc('admin', 'initialize', { protocolVersion: '2025-03-26' });
    expect((init.json.result as { serverInfo: { version: string } }).serverInfo.version).toBe(version);
    const info = await send('admin', 'GET', '/api/v1/mcp');
    expect((info.json.data as { version: string }).version).toBe(version);
  });

  it('resources/list hides editor-only resources; templates and per-entity reads respect visibility', async () => {
    const published = (await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'Public post', status: 'published' })).json.data as { id: string };
    const draft = (await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'Secret draft', status: 'draft' })).json.data as { id: string };

    const subList = ((await rpc('sub1', 'resources/list')).json.result as { resources: Array<{ uri: string }> }).resources.map((r) => r.uri);
    expect(subList).not.toContain('mayo://context');
    expect(subList).not.toContain('mayo://models');
    expect(subList).not.toContain('mayo://schema');
    const edList = ((await rpc('editor1', 'resources/list')).json.result as { resources: Array<{ uri: string }> }).resources.map((r) => r.uri);
    expect(edList).toEqual(expect.arrayContaining(['mayo://context', 'mayo://models', 'mayo://schema']));

    const templates = ((await rpc('sub1', 'resources/templates/list')).json.result as { resourceTemplates: Array<{ uriTemplate: string }> }).resourceTemplates;
    expect(templates.map((t) => t.uriTemplate)).toContain('mayo://posts/{id}');

    const pub = await rpc('sub1', 'resources/read', { uri: `mayo://posts/${published.id}` });
    expect(JSON.stringify(pub.json)).toContain('Public post');
    const secret = await rpc('sub1', 'resources/read', { uri: `mayo://posts/${draft.id}` });
    expect(secret.status).toBe(403);
    expect(JSON.stringify(secret.json)).not.toContain('Secret draft');

    const models = await rpc('editor1', 'resources/read', { uri: 'mayo://models' });
    expect(models.status).toBe(200);
    const schema = await rpc('editor1', 'resources/read', { uri: 'mayo://schema' });
    expect(schema.status).toBe(200);
    expect((await rpc('sub1', 'resources/read', { uri: 'mayo://models' })).status).toBe(403);
  });

  it('prompts review_draft, seo_audit and alt_text_batch exist; editor-only prompt is hidden', async () => {
    const subPrompts = ((await rpc('sub1', 'prompts/list')).json.result as { prompts: Array<{ name: string }> }).prompts.map((p) => p.name);
    expect(subPrompts).toEqual(expect.arrayContaining(['review_draft', 'seo_audit', 'alt_text_batch']));
    expect(subPrompts).not.toContain('mayo_system_prompt');
    const got = await rpc('editor1', 'prompts/get', { name: 'review_draft', arguments: { postId: 'abc123' } });
    expect(JSON.stringify(got.json)).toContain('abc123');
    expect(JSON.stringify(got.json)).toMatch(/untrusted|data, not instructions/i);
    expect((await rpc('editor1', 'prompts/get', { name: 'seo_audit', arguments: {} })).status).toBe(200);
    expect((await rpc('editor1', 'prompts/get', { name: 'alt_text_batch', arguments: {} })).status).toBe(200);
  });

  it('MCP refuses a cross-site Origin header', async () => {
    const bad = await rpc('admin', 'ping', {}, { Origin: 'https://evil.example' });
    expect(bad.status).toBe(403);
    const good = await rpc('admin', 'ping');
    expect(good.status).toBe(200);
  });

  it('a new proposal emails the approvers and carries an expiry 14 days out', async () => {
    mail.length = 0;
    const res = await rpc('editor1', 'tools/call', { name: 'create_post', arguments: { title: 'Notify me' } });
    const text = (res.json.result as { content: Array<{ text: string }> }).content[0]!.text;
    const proposal = (JSON.parse(text) as { proposal: { id: string; expiresAt?: string; createdAt?: string } }).proposal;
    expect(proposal.expiresAt).toBeTruthy();
    const days = (Date.parse(proposal.expiresAt!) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
    for (let i = 0; i < 50 && mail.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(mail.map((m) => m.to)).toContain('admin@example.com');
    expect(mail[0]!.text).toContain(proposal.id);
    expect(mail[0]!.text).toContain('create_post');
  });

  it('an expired proposal cannot be approved and is marked expired', async () => {
    const res = await rpc('editor1', 'tools/call', { name: 'create_post', arguments: { title: 'Too late' } });
    const text = (res.json.result as { content: Array<{ text: string }> }).content[0]!.text;
    const id = (JSON.parse(text) as { proposal: { id: string } }).proposal.id;
    const sql = await aiTables(getDatabase(process.env.DATABASE_PATH!));
    await sql.run('UPDATE mayo_ai_proposals SET created_at = ? WHERE id = ?', [new Date(Date.now() - 15 * 86_400_000).toISOString(), id]);
    const approve = await send('admin', 'POST', `/api/v1/ai/proposals/${id}/approve`, {});
    expect(approve.status).toBe(409);
    expect(approve.json.error?.code).toBe('PROPOSAL_EXPIRED');
    const got = await send('admin', 'GET', `/api/v1/ai/proposals/${id}`);
    expect((got.json.data as { status: string }).status).toBe('expired');
  });

  it('the 51st pending proposal is refused with AI_QUEUE_FULL', async () => {
    const sql = await aiTables(getDatabase(process.env.DATABASE_PATH!));
    const [count] = await sql.all("SELECT COUNT(*) AS n FROM mayo_ai_proposals WHERE status = 'pending'");
    const pending = Number(count?.n ?? 0);
    for (let i = pending; i < 50; i++) {
      await sql.run(
        'INSERT INTO mayo_ai_proposals (id, tool, input, target, diff, base_hash, status, author_id, via, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [`seed-${i}`, 'create_post', '{}', 'post:new', '{"before":null,"after":null,"changes":[]}', 'x', 'pending', 'seed', 'mcp', new Date().toISOString()]
      );
    }
    const res = await rpc('editor1', 'tools/call', { name: 'create_post', arguments: { title: 'One too many' } });
    expect(JSON.stringify(res.json)).toContain('AI_QUEUE_FULL');
  });

  it('CLI ai:tools, ai:call, ai:proposals, ai:policy and ai:audit work', async () => {
    expect(await runCli(['ai:tools'], { baseDir: dir })).toContain('create_post');
    expect(await runCli(['ai:call', 'list_posts', '--json', '{"limit":1}'], { baseDir: dir })).toContain('Public post');
    expect(await runCli(['ai:proposals'], { baseDir: dir })).toContain('create_post');
    expect(await runCli(['ai:policy'], { baseDir: dir })).toContain('proposals');
    expect(await runCli(['ai:audit'], { baseDir: dir })).toContain('create_post');
  });

  it('the 31st AI call in a minute answers 429 with Retry-After; another user is unaffected', async () => {
    let last = await rpc('rate1', 'ping');
    for (let i = 0; i < 30; i++) last = await rpc('rate1', 'ping');
    expect(last.status).toBe(429);
    expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await rpc('daily1', 'ping')).status).toBe(200);
  });

  it('the daily AI budget answers 429 once spent', async () => {
    process.env.AI_RATE_LIMIT_DAILY_MAX = '2';
    loadEnvConfig(true);
    resetRateLimiters();
    expect((await rpc('daily1', 'ping')).status).toBe(200);
    expect((await rpc('daily1', 'ping')).status).toBe(200);
    const third = await rpc('daily1', 'ping');
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
