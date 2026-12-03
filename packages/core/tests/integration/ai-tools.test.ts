import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';

/** AI1: one tool registry behind MCP, REST and the CLI. */
describe('AI tool registry (MCP, REST, CLI)', () => {
  let server: Server;
  let baseUrl: string;
  let dir: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'Password123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-ai-tools-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetLoginRateLimits();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'Tools Site', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' });
    await login('admin');
    await send('admin', 'POST', '/api/v1/users', { username: 'sub', email: 'sub@example.com', displayName: 'Sub', password: 'Password123!', roleId: 'subscriber' });
    await login('sub');
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('lists the same tools over REST and MCP, with schemas, kind and permission', async () => {
    const rest = (await (await send('admin', 'GET', '/api/v1/ai/tools')).json()) as {
      data: { items: Array<{ name: string; kind: string; permission: string | null; inputSchema: { type: string }; outputSchema: unknown }> };
    };
    const mcp = (await (await send('admin', 'POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    expect(rest.data.items.map((t) => t.name)).toEqual(mcp.result.tools.map((t) => t.name));
    const byName = Object.fromEntries(rest.data.items.map((t) => [t.name, t]));
    expect(byName.list_posts).toMatchObject({ kind: 'read', inputSchema: { type: 'object' } });
    expect(byName.create_post).toMatchObject({ kind: 'write', permission: 'posts:create' });
    expect(byName.create_model).toMatchObject({ kind: 'write', permission: 'schema:manage', backup: 'full' });
    expect(byName.update_site_settings!.inputSchema.type).toBe('object');
    expect((await send('', 'GET', '/api/v1/ai/tools')).status).toBe(401);
  });

  it('calls a tool over REST with input validation, access checks and unknown names', async () => {
    const created = (await (await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'From REST', status: 'draft' })).json()) as {
      success: boolean;
      data: { id: string; status: string };
    };
    expect(created).toMatchObject({ success: true, data: { status: 'draft' } });

    const got = (await (await send('admin', 'POST', '/api/v1/ai/tools/get_post', { idOrSlug: created.data.id })).json()) as { data: { title: string } };
    expect(got.data.title).toBe('From REST');

    const bad = await send('admin', 'POST', '/api/v1/ai/tools/create_post', { title: 'x', status: 'nonsense' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    expect((await send('admin', 'POST', '/api/v1/ai/tools/no_such_tool', {})).status).toBe(404);
    expect((await send('sub', 'POST', '/api/v1/ai/tools/site_summary', {})).status).toBe(403);
    expect((await send('sub', 'POST', '/api/v1/ai/tools/create_post', { title: 'Nope' })).status).toBe(403);

    // Same refusal over MCP as before the registry: a JSON-RPC error for the whole-tool check.
    const mcp = (await (await send('sub', 'POST', '/api/v1/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'site_summary', arguments: {} } })).json()) as {
      error?: { message: string };
    };
    expect(mcp.error?.message).toMatch(/Forbidden/);
  });

  it('runs tools from the CLI as a user', async () => {
    const list = await runCli(['ai:tool'], { baseDir: dir });
    expect(list).toMatch(/^list_posts\tread/m);
    expect(list).toMatch(/^create_model\twrite\tschema:manage/m);

    const out = await runCli(['ai:tool', 'create_post', '--json', '{"title":"From CLI","status":"published"}'], { baseDir: dir });
    const post = JSON.parse(out) as { id: string; status: string };
    expect(post.status).toBe('published');
    const listed = JSON.parse(await runCli(['ai:tool', 'list_posts', '--json', '{"limit":5}', '--user', 'admin'], { baseDir: dir })) as Array<{ id: string }>;
    expect(listed.map((p) => p.id)).toContain(post.id);

    await expect(runCli(['ai:tool', 'site_summary', '--user', 'sub'], { baseDir: dir })).rejects.toThrow(/Forbidden/);
    await expect(runCli(['ai:tool', 'list_posts', '--json', '{bad'], { baseDir: dir })).rejects.toThrow(/valid JSON/);
  });
});
