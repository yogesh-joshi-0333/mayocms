import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Round 16 plugin/API12: the extension surfaces no earlier batch touched —
// themes, no-code routes and the MCP endpoint. Input they would silently
// ignore (a mistyped confirmRisk, an unknown starter kind, a bad
// default-template action, a malformed JSON-RPC envelope) is refused with
// details before anything changes, and signed-in answers that name this
// site's themes, routes or theme source are private-cache only.

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code: string; details?: Array<{ path: string }> } };

describe('core R16 plugin/API12: themes, no-code routes, MCP strictness', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as Json };
  };
  const raw = async (method: string, path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: { Cookie: cookie, ...headers } });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-r16-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    loadEnvConfig(true);
    resetLoginRateLimits();
    resetRateLimiters();
    closeDatabase();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const install = await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'R16', adminUsername: 'admin', adminEmail: 'a@r16.test', adminPassword: 'Password123' }),
    });
    expect(install.status).toBe(200);
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'Password123' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    loadEnvConfig(true);
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('themes: starter and list refuse ignored input and stay private', async () => {
    for (const path of [
      '/api/v1/themes/starter.zip?slug=Bad_Slug!',
      '/api/v1/themes/starter.zip?kind=wordpress',
      '/api/v1/themes/starter.zip?slug=ok&slug=again',
      '/api/v1/themes/starter.zip?bogus=1',
      '/api/v1/themes?bogus=1',
    ]) {
      const res = await send('GET', path);
      expect(res.status, path).toBe(400);
      expect(res.json.error?.code).toBe('VALIDATION_ERROR');
      expect(res.json.error?.details?.length).toBeGreaterThan(0);
    }
    const starter = await raw('GET', '/api/v1/themes/starter.zip?kind=astro&slug=r16-starter');
    expect(starter.status).toBe(200);
    expect(starter.headers.get('cache-control')).toContain('private');
    expect(starter.headers.get('cache-control')).toContain('no-store');

    const list = await send('GET', '/api/v1/themes');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toContain('private');
    const etag = list.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await raw('GET', '/api/v1/themes', { 'If-None-Match': etag! });
    expect(again.status).toBe(304);
  });

  it('themes: lifecycle bodies are strict before anything changes', async () => {
    // A mistyped confirmRisk was silently dropped and the activate ran anyway.
    const typo = await send('POST', '/api/v1/themes/default/activate', { confirmrisk: true });
    expect(typo.status).toBe(400);
    expect(typo.json.error?.details?.map((d) => d.path)).toContain('confirmrisk');
    expect((await send('POST', '/api/v1/themes/default/activate', { confirmRisk: 'yes' })).status).toBe(400);
    expect((await send('POST', '/api/v1/themes/default/activate?force=1', {})).status).toBe(400);
    expect((await send('POST', '/api/v1/themes/default/rebuild', { force: true })).status).toBe(400);
    expect((await send('DELETE', '/api/v1/themes/default/sample-content', { force: true })).status).toBe(400);
    const del = await send('DELETE', '/api/v1/themes/default?force=1');
    expect(del.status).toBe(400);
    expect(del.json.error?.code).toBe('VALIDATION_ERROR');
    const dup = await send('POST', '/api/v1/themes/default/duplicate', { slug: 'r16-copy', name: 'Copy', extra: 1 });
    expect(dup.status).toBe(400);
    expect(dup.json.error?.details?.map((d) => d.path)).toContain('extra');
    // Theme source answers are never shared-cacheable; repeated path is refused.
    const files = await raw('GET', '/api/v1/themes/default/files');
    expect(files.headers.get('cache-control')).toContain('no-store');
    expect((await send('GET', '/api/v1/themes/default/files/content?path=a&path=b')).status).toBe(400);
    expect((await send('GET', '/api/v1/themes/default/files?bogus=1')).status).toBe(400);
    const download = await raw('GET', '/api/v1/themes/default/download');
    expect(download.headers.get('cache-control')).toContain('no-store');
  });

  it('no-code routes: list/table/template strict, private, ETag', async () => {
    expect((await send('GET', '/api/v1/routes?bogus=1')).status).toBe(400);
    expect((await send('GET', '/api/v1/routes/table?bogus=1')).status).toBe(400);
    const list = await send('GET', '/api/v1/routes');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toContain('private');
    const etag = list.headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await raw('GET', '/api/v1/routes', { 'If-None-Match': etag! })).status).toBe(304);
    const table = await send('GET', '/api/v1/routes/table');
    expect(table.headers.get('cache-control')).toContain('private');
    expect(table.headers.get('etag')).toBeTruthy();

    // Unknown action used to answer 200 with an empty template; unknown model
    // silently fell back to the generic one.
    const badAction = await send('GET', '/api/v1/routes/default-template?action=bogus');
    expect(badAction.status).toBe(400);
    expect(badAction.json.error?.details?.map((d) => d.path)).toContain('action');
    expect((await send('GET', '/api/v1/routes/default-template')).status).toBe(400);
    expect((await send('GET', '/api/v1/routes/default-template?action=show&action=list')).status).toBe(400);
    const noModel = await send('GET', '/api/v1/routes/default-template?action=show&model=no-such-model');
    expect(noModel.status).toBe(404);
    expect(noModel.json.error?.code).toBe('MODEL_NOT_FOUND');
    const ok = await send('GET', '/api/v1/routes/default-template?action=page');
    expect(ok.status).toBe(200);
    expect(typeof ok.json.data?.template).toBe('string');
  });

  it('no-code routes: delete and plugin.zip refuse ignored input, route untouched', async () => {
    const created = await send('POST', '/api/v1/routes', { method: 'GET', path: '/r16-old', action: 'redirect', target: '/shop', status: 301 });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = String((created.json.data as { id: string }).id);
    expect((await send('POST', '/api/v1/routes?bogus=1', { method: 'GET', path: '/r16-x', action: 'redirect', target: '/shop' })).status).toBe(400);
    const zip = await raw('GET', `/api/v1/routes/${id}/plugin.zip`);
    expect(zip.status).toBe(200);
    expect(zip.headers.get('cache-control')).toContain('no-store');
    expect((await send('GET', `/api/v1/routes/${id}/plugin.zip?bogus=1`)).status).toBe(400);
    expect((await send('DELETE', `/api/v1/routes/${id}`, { force: true })).status).toBe(400);
    expect((await send('DELETE', `/api/v1/routes/${id}?force=1`)).status).toBe(400);
    const list = await send('GET', '/api/v1/routes');
    expect(JSON.stringify(list.json.data)).toContain('/r16-old');
    expect((await send('DELETE', `/api/v1/routes/${id}`)).status).toBe(200);
  });

  it('mcp: malformed JSON-RPC envelopes are refused, valid calls still work', async () => {
    const rpc = async (body: unknown) => {
      const res = await send('POST', '/api/v1/mcp', body);
      return { status: res.status, json: res.json as unknown as { id?: unknown; result?: unknown; error?: { code: number } } };
    };
    const batch = await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
    expect(batch.status).toBe(400);
    expect(batch.json.error?.code).toBe(-32600);
    expect((await rpc({ id: 1, method: 'ping' })).json.error?.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '1.0', id: 1, method: 'ping' })).json.error?.code).toBe(-32600);
    const badId = await rpc({ jsonrpc: '2.0', id: { x: 1 }, method: 'ping' });
    expect(badId.json.error?.code).toBe(-32600);
    expect(badId.json.id).toBeNull();
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 42 })).json.error?.code).toBe(-32600);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping', params: [] })).json.error?.code).toBe(-32602);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ping', arguments: [] } })).json.error?.code).toBe(-32602);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { arguments: {} } })).json.error?.code).toBe(-32602);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 42 } })).json.error?.code).toBe(-32602);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'seo_audit', arguments: 'x' } })).json.error?.code).toBe(-32602);

    const ping = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' });
    expect(ping.status).toBe(200);
    expect(ping.json.result).toEqual({});
    expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);

    // The DNS-rebinding Origin guard covered POST only; GET lists the tools.
    const foreign = await raw('GET', '/api/v1/mcp', { Origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    const probe = await raw('GET', '/api/v1/mcp');
    expect(probe.status).toBe(200);
    expect(probe.headers.get('cache-control')).toContain('no-store');
  });
});
