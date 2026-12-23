import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Scan B13: a standard MCP client (Streamable HTTP transport) sends `initialize`, then the
// `notifications/initialized` notification, may probe GET for an SSE stream and sends `ping`.
// Mayo answered the notification with 400 "Unsupported MCP method", so clients gave up after connecting.
describe('MCP works with standard clients', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let auth = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const post = (body: unknown) => fetch(`${baseUrl}/api/v1/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: auth },
    body: JSON.stringify(body),
  });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-mcp-clients-'));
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
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const ap = await fetch(`${baseUrl}/api/v1/auth/app-passwords`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: baseUrl },
      body: JSON.stringify({ name: 'MCP client', password: 'Password123' }),
    });
    const token = ((await ap.json()) as { data: { token: string } }).data.token;
    auth = `Basic ${Buffer.from(`admin:${token}`).toString('base64')}`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true });
  });

  it('accepts the initialized notification with 202 and no body', async () => {
    const init = await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(init.status).toBe(200);
    const res = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('');
    const list = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.status).toBe(200);
  });

  it('accepts other notifications and client responses without an error', async () => {
    expect((await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })).status).toBe(202);
    expect((await post({ jsonrpc: '2.0', id: 5, result: {} })).status).toBe(202);
  });

  it('answers ping with an empty result', async () => {
    const res = await post({ jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  });

  it('agrees on a newer protocol version the client asks for, and falls back for unknown ones', async () => {
    const newer = await post({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(((await newer.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-06-18');
    const unknown = await post({ jsonrpc: '2.0', id: 4, method: 'initialize', params: { protocolVersion: '1999-01-01', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(((await unknown.json()) as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2024-11-05');
  });

  it('says 405 when a client asks GET for an SSE stream (no server-sent stream)', async () => {
    const res = await fetch(`${baseUrl}/api/v1/mcp`, { headers: { Accept: 'text/event-stream', Authorization: auth } });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toContain('POST');
    const plain = await fetch(`${baseUrl}/api/v1/mcp`, { headers: { Authorization: auth } });
    expect(plain.status).toBe(200);
  });

  it('still refuses an unknown method that expects an answer', async () => {
    const res = await post({ jsonrpc: '2.0', id: 6, method: 'nope/nothing' });
    expect(res.status).toBe(400);
  });
});
