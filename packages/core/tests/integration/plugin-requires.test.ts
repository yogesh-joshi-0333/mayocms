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

// plugin.json "requires": an add-on is switched on only after its base plugin, and the base stays on
// (and installed) while the add-on is on.
describe('plugin requires (dependencies)', () => {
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
  const upload = async (manifest: Record<string, unknown>) => {
    const slug = String(manifest.slug);
    const zip = new AdmZip();
    zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ entry: 'index.cjs', permissions: [], ...manifest })));
    zip.addFile(`${slug}/index.cjs`, Buffer.from('module.exports = { register() {} };'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), `${slug}.zip`);
    expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
  };
  const toggle = async (slug: string) => {
    const res = await send('POST', `/api/v1/plugins/${slug}/toggle`, { grantedPermissions: [] });
    return { status: res.status, body: (await res.json()) as { data?: { isActive: boolean }; error?: { code: string; message: string } } };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-requires-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'R', adminUsername: 'admin', adminEmail: 'a@r.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@r.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('refuses the add-on until the base is on, then keeps the base on and installed', async () => {
    await upload({ slug: 'addon', name: 'Add-on', version: '1.0.0', requires: [{ slug: 'base', version: '>=1.0.0' }] });
    let res = await toggle('addon');
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('PLUGIN_REQUIREMENTS_MISSING');
    expect(res.body.error?.message).toContain('"base" >=1.0.0, which is not installed');

    await upload({ slug: 'base', name: 'Base', version: '1.2.0' });
    expect((await toggle('addon')).body.error?.message).toContain('Base, which is switched off');
    expect((await toggle('base')).body.data?.isActive).toBe(true);
    expect((await toggle('addon')).body.data?.isActive).toBe(true);

    res = await toggle('base');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'PLUGIN_REQUIRED_BY_OTHERS', message: 'Add-on needs this plugin. Switch it off first.' });
    expect((await send('DELETE', '/api/v1/plugins/base')).status).toBe(409);

    expect((await toggle('addon')).body.data?.isActive).toBe(false);
    expect((await toggle('base')).body.data?.isActive).toBe(false);
  });
});
