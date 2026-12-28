import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { registerTool, ToolError } from '../../src/server/services/ai/tool-registry.js';
import { SchemaError } from '../../src/server/services/schema/schema-service.js';

// Security follow-up F11: an unexpected failure inside a tool must not send its internal message (SQL names, file
// paths) to the client. Errors meant for people (ToolError, SchemaError) still say what is wrong.
describe('MCP tool errors', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const failing = (name: string, error: () => Error) =>
    registerTool({ name, description: 'test', kind: 'read', permission: null, input: z.object({}), output: z.any(), run: async () => { throw error(); } });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await fetch(`${baseUrl}/api/v1/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    return (await res.json()) as { result?: { isError?: boolean; content: Array<{ text: string }> } };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-mcp-errors-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'M', adminUsername: 'admin', adminEmail: 'a@m.test', adminPassword: 'Password123' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify({ email: 'admin', password: 'Password123' }) });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    failing('test_boom', () => new Error('SQLITE_ERROR: no such column secret_col in C:\\sites\\shop\\data\\mayo.db'));
    failing('test_tool_error', () => new ToolError('NOT_ALLOWED', 'That title is already used.'));
    failing('test_schema_error', () => new SchemaError('VALIDATION_ERROR', 'The price must be a number.'));
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses an argument the tool does not know, and names the known ones', async () => {
    registerTool({ name: 'test_args', description: 'test', kind: 'read', permission: null, input: z.object({ title: z.string().optional() }), output: z.any(), run: async () => ({ ok: true }) });
    const wrong = await call('test_args', { titel: 'x' });
    expect(wrong.result?.isError).toBe(true);
    expect(wrong.result?.content[0]?.text).toContain('Unknown argument "titel". test_args takes: title.');
    expect((await call('test_args', { title: 'x' })).result?.isError).toBeFalsy();
  });

  it('hides the message of an unexpected failure', async () => {
    const out = await call('test_boom');
    expect(out.result?.isError).toBe(true);
    const text = out.result!.content.map((c) => c.text).join(' ');
    expect(text).toBe('Tool execution failed');
    expect(text).not.toMatch(/secret_col|sqlite|mayo\.db|sites/i);
  });

  it('keeps the message of errors meant for people', async () => {
    expect((await call('test_tool_error')).result!.content[0]!.text).toBe('NOT_ALLOWED: That title is already used.');
    expect((await call('test_schema_error')).result!.content[0]!.text).toBe('The price must be a number.');
  });
});
