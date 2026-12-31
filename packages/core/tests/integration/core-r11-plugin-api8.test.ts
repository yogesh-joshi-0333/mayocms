import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { recordPluginLog, recordPluginHostCall, resetPluginDiagnostics } from '../../src/server/services/plugins/plugin-diagnostics.js';
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';
import { webhookDeliveries } from '../../src/server/db/schema.js';
import { execRun } from '../../src/server/db/async-adapter.js';

// example.com is the public webhook host; answer DNS locally (some networks map it into reserved ranges).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

describe('core R11 plugin/API8: diagnostics, settings contract, webhooks, jobs', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r11-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    resetPluginDiagnostics();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'R11', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
        branding: { brandName: 'Mayo', primaryColor: '#2563eb' },
      }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'admin', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const zip = new AdmZip();
    const manifest = {
      slug: 'r11-demo', name: 'R11 Demo', version: '1.0.0', entry: 'index.cjs',
      permissions: ['admin:page', 'options:own'],
      settings: [
        { key: 'greeting', label: 'Greeting', type: 'text', default: 'Hello', maxLength: 10 },
        { key: 'maxItems', label: 'Max Items', type: 'number', default: 5, min: 1, max: 20 },
        { key: 'api_key', label: 'API key', type: 'password', maxLength: 12 },
      ],
    };
    zip.addFile('r11-demo/plugin.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('r11-demo/index.cjs', Buffer.from('module.exports = { register() {} };'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'r11-demo.zip');
    const up = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/r11-demo/toggle', { grantedPermissions: manifest.permissions })).status).toBe(200);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    resetPluginDiagnostics();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('diagnostics: level/search/limit filters, log counts, ETag/304, clear keeps health', async () => {
    recordPluginLog('r11-demo', 'info', 'started ok');
    recordPluginLog('r11-demo', 'warn', 'slow fetch');
    recordPluginLog('r11-demo', 'error', 'fetch failed');
    recordPluginLog('r11-demo', 'error', 'second failure');
    recordPluginHostCall('r11-demo', 'options.get');
    recordPluginHostCall('r11-demo', 'http.fetch', true);

    const all = await send('GET', '/api/v1/plugins/r11-demo/diagnostics');
    expect(all.status).toBe(200);
    const etag = all.headers.get('etag');
    expect(etag).toBeTruthy();
    const allJson = (await all.json()) as { data: { logs: unknown[]; logCounts: Record<string, number> } };
    expect(allJson.data.logs).toHaveLength(4);
    expect(allJson.data.logCounts).toEqual({ info: 1, warn: 1, error: 2 });
    expect((await send('GET', '/api/v1/plugins/r11-demo/diagnostics', undefined, { 'If-None-Match': etag! })).status).toBe(304);

    const errors = (await (await send('GET', '/api/v1/plugins/r11-demo/diagnostics?level=error&limit=1')).json()) as { data: { logs: Array<{ message: string }> } };
    expect(errors.data.logs.map((l) => l.message)).toEqual(['second failure']);
    const search = (await (await send('GET', '/api/v1/plugins/r11-demo/diagnostics?search=FETCH')).json()) as { data: { logs: unknown[] } };
    expect(search.data.logs).toHaveLength(2);
    expect((await send('GET', '/api/v1/plugins/r11-demo/diagnostics?level=debug')).status).toBe(400);
    expect((await send('GET', '/api/v1/plugins/r11-demo/diagnostics?limit=0')).status).toBe(400);
    expect((await send('GET', '/api/v1/plugins/r11-demo/diagnostics?limit=abc')).status).toBe(400);

    const cleared = await send('DELETE', '/api/v1/plugins/r11-demo/diagnostics');
    expect(cleared.status).toBe(200);
    const after = (await (await send('GET', '/api/v1/plugins/r11-demo/diagnostics')).json()) as { data: { logs: unknown[]; hostCalls: { total: number } } };
    expect(after.data.logs).toHaveLength(0);
    expect(after.data.hostCalls.total).toBe(0);
    expect((await send('DELETE', '/api/v1/plugins/no-such-plugin/diagnostics')).status).toBe(404);
  });

  it('settings: declared min/max/maxLength enforced, empty body refused, ETag + If-Match, PATCH', async () => {
    expect((await send('PUT', '/api/v1/plugins/r11-demo/settings', { greeting: 'this is far too long' })).status).toBe(400);
    expect((await send('PUT', '/api/v1/plugins/r11-demo/settings', { maxItems: 0 })).status).toBe(400);
    expect((await send('PUT', '/api/v1/plugins/r11-demo/settings', { maxItems: 21 })).status).toBe(400);
    expect((await send('PUT', '/api/v1/plugins/r11-demo/settings', { api_key: 'x'.repeat(13) })).status).toBe(400);
    expect((await send('PUT', '/api/v1/plugins/r11-demo/settings', {})).status).toBe(400);

    const get1 = await send('GET', '/api/v1/plugins/r11-demo/settings');
    expect(get1.status).toBe(200);
    const etag = get1.headers.get('etag');
    expect(etag).toBeTruthy();
    expect((await send('GET', '/api/v1/plugins/r11-demo/settings', undefined, { 'If-None-Match': etag! })).status).toBe(304);

    const stale = await send('PUT', '/api/v1/plugins/r11-demo/settings', { greeting: 'Hi' }, { 'If-Match': '"stale"' });
    expect(stale.status).toBe(412);
    const ok = await send('PATCH', '/api/v1/plugins/r11-demo/settings', { greeting: 'Hi', maxItems: 20 }, { 'If-Match': etag! });
    expect(ok.status).toBe(200);
    const get2 = (await (await send('GET', '/api/v1/plugins/r11-demo/settings')).json()) as { data: { values: Record<string, unknown> } };
    expect(get2.data.values.greeting).toBe('Hi');
    expect(get2.data.values.maxItems).toBe(20);
  });

  it('webhooks: strict bodies, empty update refused, disabled test refused, delivery purge keeps pending', async () => {
    const bad = await send('POST', '/api/v1/webhooks', { name: 'X', url: 'https://example.com/hook', events: ['save_post'], typo: true });
    expect(bad.status).toBe(400);
    const createdRes = await send('POST', '/api/v1/webhooks', { name: 'R11', url: 'https://example.com/hook', events: ['save_post'] });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { webhook: { id: string } } };
    const id = created.data.webhook.id;

    expect((await send('PUT', `/api/v1/webhooks/${id}`, {})).status).toBe(400);
    expect((await send('PUT', `/api/v1/webhooks/${id}`, { name: 'R11b', nope: 1 })).status).toBe(400);
    expect((await send('PUT', `/api/v1/webhooks/${id}`, { isActive: false })).status).toBe(200);
    const testDisabled = await send('POST', `/api/v1/webhooks/${id}/test`, {});
    expect(testDisabled.status).toBe(409);
    expect(((await testDisabled.json()) as { error: { code: string } }).error.code).toBe('WEBHOOK_DISABLED');

    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recent = new Date().toISOString();
    for (const [did, status, at] of [['r11-old-failed', 'failed', old], ['r11-old-success', 'success', old], ['r11-old-pending', 'pending', old], ['r11-new-failed', 'failed', recent]] as const) {
      await execRun(db.insert(webhookDeliveries).values({
        id: did, webhookId: id, event: 'save_post', payloadJson: '{}', status, attempts: 1, createdAt: at,
      }));
    }
    expect((await send('POST', `/api/v1/webhooks/${id}/deliveries/purge`, { olderThanDays: 0 })).status).toBe(400);
    expect((await send('POST', `/api/v1/webhooks/${id}/deliveries/purge`, { status: 'pending' })).status).toBe(400);
    const purge = await send('POST', `/api/v1/webhooks/${id}/deliveries/purge`, { olderThanDays: 30 });
    expect(purge.status).toBe(200);
    expect(((await purge.json()) as { data: { purged: number } }).data.purged).toBe(2);
    const left = (await (await send('GET', `/api/v1/webhooks/${id}/deliveries`)).json()) as { data: { items: Array<{ id: string }> } };
    expect(left.data.items.map((d) => d.id).sort()).toEqual(['r11-new-failed', 'r11-old-pending']);
    expect((await send('POST', '/api/v1/webhooks/no-such/deliveries/purge', {})).status).toBe(404);
  });

  it('jobs: single read with ETag/304, process options validated, purge-dead type validated', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const job = await enqueueJob(db, { type: 'r11:noop', payload: { token: 'hide-me', n: 1 } });
    const one = await send('GET', `/api/v1/tools/jobs/${job.id}`);
    expect(one.status).toBe(200);
    const etag = one.headers.get('etag');
    expect(etag).toBeTruthy();
    const oneJson = (await one.json()) as { data: { job: { id: string; payload: Record<string, unknown> } } };
    expect(oneJson.data.job.id).toBe(job.id);
    expect(oneJson.data.job.payload.token).toBe('[redacted]');
    expect((await send('GET', `/api/v1/tools/jobs/${job.id}`, undefined, { 'If-None-Match': etag! })).status).toBe(304);
    expect((await send('GET', '/api/v1/tools/jobs/no-such-job')).status).toBe(404);
    // The fixed stats route still wins over /jobs/:id.
    expect((await send('GET', '/api/v1/tools/jobs/stats')).status).toBe(200);

    expect((await send('POST', '/api/v1/tools/jobs/process', { limit: 0 })).status).toBe(400);
    expect((await send('POST', '/api/v1/tools/jobs/process', { concurrency: 99 })).status).toBe(400);
    expect((await send('POST', '/api/v1/tools/jobs/process', { types: ['bad type!'] })).status).toBe(400);
    expect((await send('POST', '/api/v1/tools/jobs/process', { queue: 'x' })).status).toBe(400);
    const processed = await send('POST', '/api/v1/tools/jobs/process', { limit: 5, concurrency: 2, types: ['r11:noop'] });
    expect(processed.status).toBe(200);
    expect(((await processed.json()) as { data: { processed: number } }).data.processed).toBe(1);

    expect((await send('POST', '/api/v1/tools/jobs/purge-dead?type=bad%20type!')).status).toBe(400);
    expect((await send('POST', '/api/v1/tools/jobs/purge-dead?type=r11:noop')).status).toBe(200);
  });
});
