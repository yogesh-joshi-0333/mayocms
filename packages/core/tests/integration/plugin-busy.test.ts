import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// A plugin answers one request at a time. Requests waiting their turn must not count as "hung":
// a burst of visitors used to kill a healthy plugin and, after three bursts, switch it off.
const CODE = `module.exports = { register(ctx) { const r = ctx.createRouter();
  r.get('/work', (q, s) => { const until = Date.now() + 40; while (Date.now() < until) {} s.json({ ok: true }); });
  ctx.mountApiRouter('/', r); } };`;

describe('a busy plugin', () => {
  let siteDir: string;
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

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-busy-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'B', adminUsername: 'admin', adminEmail: 'a@b.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@b.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const zip = new AdmZip();
    zip.addFile('busy/plugin.json', Buffer.from(JSON.stringify({ slug: 'busy', name: 'Busy', version: '1.0.0', entry: 'index.cjs', permissions: ['rest:register'] })));
    zip.addFile('busy/index.cjs', Buffer.from(CODE));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'busy.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    expect((await send('POST', '/api/v1/plugins/busy/toggle', { grantedPermissions: ['rest:register'] })).status).toBe(200);
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('answers a burst that takes longer than one request is allowed to', async () => {
    // 60 requests of 40 ms each: about 2.4 s of work in one queue.
    const statuses = await Promise.all(Array.from({ length: 60 }, async () => (await send('GET', '/api/v1/busy/work')).status));
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    expect((await send('GET', '/api/v1/busy/work')).status).toBe(200);
  });
});
