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
import { enqueueJob } from '../../src/server/services/jobs/job-queue.js';
import { listAudit } from '../../src/server/services/audit/audit-log-service.js';

// example.com is the public webhook host; answer DNS locally (some networks map it into reserved ranges).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

describe('core R12 plugin/API9: desired-state activation, strict action bodies, audit gaps', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const send = (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const auditActions = async () =>
    (await listAudit(getDatabase().db, { limit: 200 })).map((e) => e.action);

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-r12-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'R12', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com',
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
    expect(cookie).not.toBe('');

    const zip = new AdmZip();
    zip.addFile('r12-demo/plugin.json', Buffer.from(JSON.stringify({
      slug: 'r12-demo', name: 'R12 Demo', version: '1.0.0', entry: 'index.cjs',
      permissions: ['options:own'],
    })));
    zip.addFile('r12-demo/index.cjs', Buffer.from('module.exports = { register() {} };'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'r12-demo.zip');
    const up = await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
    expect(up.status).toBe(201);
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('activate/deactivate are idempotent desired-state calls with a strict consent body', async () => {
    // Consent is still required to switch on, and the body is validated strictly.
    expect((await send('POST', '/api/v1/plugins/r12-demo/activate', {})).status).toBe(400);
    const coerced = await send('POST', '/api/v1/plugins/r12-demo/activate', { grantedPermissions: [123] });
    expect(coerced.status).toBe(400);
    expect((await coerced.json()).error.code).toBe('VALIDATION_ERROR');
    expect((await send('POST', '/api/v1/plugins/r12-demo/activate', { grantedPermissions: ['options:own'], bogus: 1 })).status).toBe(400);
    expect((await send('POST', '/api/v1/plugins/r12-demo/activate', { grantedPermissions: ['options:own'], confirmDataChanges: 'yes' })).status).toBe(400);
    expect((await send('POST', '/api/v1/plugins/no-such/activate', { grantedPermissions: [] })).status).toBe(404);

    const on = await send('POST', '/api/v1/plugins/r12-demo/activate', { grantedPermissions: ['options:own'] });
    expect(on.status).toBe(200);
    expect((await on.json()).data).toMatchObject({ slug: 'r12-demo', isActive: true, changed: true });

    // Already on: a retry is a no-op, no fresh consent needed, no second audit entry.
    const again = await send('POST', '/api/v1/plugins/r12-demo/activate', {});
    expect(again.status).toBe(200);
    expect((await again.json()).data).toMatchObject({ isActive: true, changed: false });
    expect((await auditActions()).filter((a) => a === 'plugin.activated')).toHaveLength(1);

    // Toggle keeps working but rejects duplicate grants instead of flipping the plugin off.
    expect((await send('POST', '/api/v1/plugins/r12-demo/toggle', { grantedPermissions: ['options:own', 'options:own'] })).status).toBe(400);

    const off = await send('POST', '/api/v1/plugins/r12-demo/deactivate', {});
    expect(off.status).toBe(200);
    expect((await off.json()).data).toMatchObject({ isActive: false, changed: true });
    const offAgain = await send('POST', '/api/v1/plugins/r12-demo/deactivate', {});
    expect(offAgain.status).toBe(200);
    expect((await offAgain.json()).data).toMatchObject({ isActive: false, changed: false });
    expect((await auditActions()).filter((a) => a === 'plugin.deactivated')).toHaveLength(1);

    // Rollback takes no body either.
    expect((await send('POST', '/api/v1/plugins/r12-demo/rollback', { bogus: 1 })).status).toBe(400);
  });

  it('starter.zip refuses an invalid slug instead of silently renaming it', async () => {
    expect((await send('GET', '/api/v1/plugins/starter.zip?slug=Bad_Slug!')).status).toBe(400);
    expect((await send('GET', '/api/v1/plugins/starter.zip?slug=a')).status).toBe(400);
    const ok = await send('GET', '/api/v1/plugins/starter.zip?slug=ok-plugin');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-disposition')).toContain('ok-plugin.zip');
    expect((await send('GET', '/api/v1/plugins/starter.zip')).status).toBe(200);
  });

  it('webhook test/redeliver take no body, and a queued test is audited', async () => {
    const created = await send('POST', '/api/v1/webhooks', {
      name: 'R12 hook', url: 'https://example.com/hook', events: ['save_post'],
    });
    expect(created.status).toBe(201);
    const hook = (await created.json()).data.webhook;
    const id = hook.id as string;
    expect(id).toBeTruthy();

    expect((await send('POST', `/api/v1/webhooks/${id}/test`, { bogus: 1 })).status).toBe(400);
    const deliveries = await (await send('GET', `/api/v1/webhooks/${id}/deliveries`)).json();
    expect(deliveries.data.items).toHaveLength(0);

    const test = await send('POST', `/api/v1/webhooks/${id}/test`, {});
    expect(test.status).toBe(202);
    const deliveryId = (await test.json()).data.queuedDeliveries[0] as string;
    expect((await send('POST', `/api/v1/webhooks/${id}/deliveries/${deliveryId}/redeliver`, { bogus: 1 })).status).toBe(400);
    expect(await auditActions()).toContain('webhook.test_queued');
  });

  it('job list validates the type filter; job actions take no body and are audited', async () => {
    const { db } = getDatabase();
    const job = await enqueueJob(db, { type: 'r12:demo', payload: {} });

    expect((await send('GET', '/api/v1/tools/jobs?type=bad%20type')).status).toBe(400);
    const listed = await (await send('GET', '/api/v1/tools/jobs?type=r12%3Ademo')).json();
    expect(listed.data.items.map((j: { id: string }) => j.id)).toContain(job.id);

    expect((await send('POST', `/api/v1/tools/jobs/${job.id}/retry`, { bogus: 1 })).status).toBe(400);
    expect((await send('POST', `/api/v1/tools/jobs/${job.id}/retry`, {})).status).toBe(200);
    expect((await send('POST', `/api/v1/tools/jobs/${job.id}/cancel`, { bogus: 1 })).status).toBe(400);
    expect((await send('POST', `/api/v1/tools/jobs/${job.id}/cancel`, {})).status).toBe(200);

    const job2 = await enqueueJob(db, { type: 'r12:demo', payload: {} });
    expect((await send('DELETE', `/api/v1/tools/jobs/${job2.id}`)).status).toBe(200);
    expect((await send('POST', '/api/v1/tools/jobs/purge-completed', { bogus: 1 })).status).toBe(400);
    expect((await send('POST', '/api/v1/tools/jobs/purge-completed', {})).status).toBe(200);
    expect((await send('POST', '/api/v1/tools/jobs/purge-dead', {})).status).toBe(200);

    const actions = await auditActions();
    for (const action of ['job.retried', 'job.cancelled', 'job.deleted', 'job.purged_completed', 'job.purged_dead']) {
      expect(actions).toContain(action);
    }
  });
});
