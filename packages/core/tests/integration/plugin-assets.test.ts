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

// P1-10: /plugin-assets/<slug>/ serves CSS, images and fonts of active plugins (never JS), with
// nosniff and a sandboxing CSP; declared styles are linked on public pages; the site CSP is unchanged.

describe('plugin static assets', () => {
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
  const install = (assets: unknown) => {
    const zip = new AdmZip();
    zip.addFile('styled/plugin.json', Buffer.from(JSON.stringify({ slug: 'styled', name: 'Styled', version: '1.0.0', entry: 'index.cjs', permissions: [], assets })));
    zip.addFile('styled/index.cjs', Buffer.from('module.exports = { register() {} };'));
    zip.addFile('styled/assets/style.css', Buffer.from('.price{color:red}'));
    zip.addFile('styled/assets/img/logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    zip.addFile('styled/assets/app.js', Buffer.from('alert(1)'));
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'styled.zip');
    return fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };
  const get = (path: string) => fetch(`${baseUrl}${path}`);

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-plugin-assets-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'A', adminUsername: 'admin', adminEmail: 'a@a.test', adminPassword: 'Password123' });
    cookie = ((await send('POST', '/api/v1/auth/login', { email: 'a@a.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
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

  it('refuses style paths outside assets/', async () => {
    expect((await install({ styles: ['../x.css'] })).status).toBe(400);
  });

  it('serves CSS and images of active plugins only, never JavaScript or files outside assets/', async () => {
    expect((await install({ styles: ['assets/style.css'] })).status).toBe(201);
    expect((await get('/plugin-assets/styled/style.css')).status).toBe(404);
    expect((await send('POST', '/api/v1/plugins/styled/toggle', { grantedPermissions: [] })).status).toBe(200);

    const css = await get('/plugin-assets/styled/style.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(css.headers.get('x-content-type-options')).toBe('nosniff');
    const svg = await get('/plugin-assets/styled/img/logo.svg');
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-security-policy')).toContain('sandbox');
    expect((await get('/plugin-assets/styled/app.js')).status).toBe(404);
    expect((await get('/plugin-assets/styled/..%2Fplugin.json')).status).toBe(404);
    expect((await get('/plugin-assets/styled/%2e%2e/index.cjs')).status).toBe(404);

    const home = await (await get('/')).text();
    expect(home).toContain('<link rel="stylesheet" href="/plugin-assets/styled/style.css">');
    expect(home).not.toContain('app.js');
  });

  it('stops serving and linking after deactivation', async () => {
    expect((await send('POST', '/api/v1/plugins/styled/toggle', {})).status).toBe(200);
    expect((await get('/plugin-assets/styled/style.css')).status).toBe(404);
    expect(await (await get('/')).text()).not.toContain('/plugin-assets/styled/');
  });
});
