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

// activate({ previousVersion }) is where a plugin upgrades its data: it needs real time, and a failed
// run must be tried again, not recorded as done.
const PERMS = ['rest:register', 'storage'];
const code = (body: string) => `module.exports = {
  async activate(ctx, info) {
    const seen = JSON.parse((await ctx.storage.get('seen')) || '[]');
    seen.push(info.previousVersion);
    await ctx.storage.set('seen', seen);
    ${body}
  },
  register(ctx) { const r = ctx.createRouter();
    r.get('/seen', async (q, s) => s.json(JSON.parse((await ctx.storage.get('seen')) || '[]')), { auth: 'settings:manage' });
    ctx.mountApiRouter('/', r); } };`;

describe('plugin activate() on install and upgrade', () => {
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
  const install = async (version: string, body: string) => {
    const zip = new AdmZip();
    zip.addFile('up/plugin.json', Buffer.from(JSON.stringify({ slug: 'up', name: 'Up', version, entry: 'index.cjs', permissions: PERMS })));
    zip.addFile('up/index.cjs', Buffer.from(code(body)));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'up.zip');
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
    const res = await send('POST', '/api/v1/plugins/up/toggle', { grantedPermissions: PERMS });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { warning?: string } }).data.warning;
  };
  const seen = async () => (await (await send('GET', '/api/v1/up/seen')).json()) as Array<string | null>;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-upgrade-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'U', adminUsername: 'admin', adminEmail: 'a@u.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@u.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('gives a slow upgrade time, and tries a failed one again', async () => {
    // Slower than the 1 s a normal request gets.
    expect(await install('1.0.0', "const until = Date.now() + 2000; while (Date.now() < until) {}")).toBeUndefined();
    expect(await seen()).toEqual([null]);

    expect(await install('2.0.0', "throw new Error('column missing');")).toContain('column missing');
    expect(await seen()).toEqual([null, '1.0.0']);

    // The fixed release is still told that the data is at 1.0.0.
    expect(await install('2.0.1', '')).toBeUndefined();
    expect(await seen()).toEqual([null, '1.0.0', '1.0.0']);
  });
});
