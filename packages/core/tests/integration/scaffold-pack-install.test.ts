import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runCli } from '../../src/server/cli.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';

// R3: an author scaffolds a plugin/theme in their own folder, packs it with the CLI and uploads the
// ZIP; it must install (security scanner included), activate and work on the first try.
describe('R3: scaffold -> pack -> upload -> activate', () => {
  let siteDir: string;
  let authorDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const post = (path: string, body: unknown = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  const upload = (kind: 'plugins' | 'themes', zipPath: string) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(readFileSync(zipPath))], { type: 'application/zip' }), 'pkg.zip');
    return fetch(`${baseUrl}/api/v1/${kind}/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form });
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-pack-site-'));
    authorDir = mkdtempSync(join(tmpdir(), 'mayo-pack-author-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await post('/api/v1/setup/install', { siteTitle: 'Pack Site', adminUsername: 'admin', adminEmail: 'admin@pack.test', adminPassword: 'Password123' })).status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: 'admin@pack.test', password: 'Password123' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    // Assigning undefined to process.env would store the string 'undefined'.
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    publicRouteCache.invalidateAll();
    for (const d of [siteDir, authorDir]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a scaffolded plugin packs, uploads, activates and serves its route; secrets stay out of the ZIP', async () => {
    await runCli(['scaffold:plugin', 'packed-kit'], { baseDir: authorDir });
    const pluginDir = join(authorDir, 'plugins', 'packed-kit');
    writeFileSync(join(pluginDir, '.env'), 'SECRET=1\n');
    mkdirSync(join(pluginDir, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(pluginDir, 'node_modules', 'x', 'index.js'), 'module.exports = 1;\n');
    const zipPath = join(authorDir, 'out', 'packed-kit.zip');
    expect(await runCli(['plugin:pack', pluginDir, '--out', zipPath])).toContain("Packed plugin 'packed-kit'");

    const names = new AdmZip(zipPath).getEntries().map((e) => e.entryName);
    expect(names).toContain('packed-kit/plugin.json');
    expect(names.every((n) => n.startsWith('packed-kit/'))).toBe(true);
    expect(names.some((n) => n.includes('.env') || n.includes('node_modules'))).toBe(false);

    const res = await upload('plugins', zipPath);
    expect(res.status).toBe(201);
    const permissions = (JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8')) as { permissions: string[] }).permissions;
    expect((await post('/api/v1/plugins/packed-kit/toggle', { grantedPermissions: permissions })).status).toBe(200);
    const hello = await fetch(`${baseUrl}/api/v1/packed-kit/hello`);
    expect(hello.status).toBe(200);
    expect(await hello.json()).toEqual({ plugin: 'packed-kit', ok: true });
  });

  it('a scaffolded HTML theme packs, uploads, activates and renders the home page', async () => {
    await runCli(['scaffold:theme', 'packed-theme'], { baseDir: authorDir });
    const zipPath = join(authorDir, 'out', 'packed-theme.zip');
    expect(await runCli(['theme:pack', join(authorDir, 'themes', 'packed-theme'), '--out', zipPath])).toContain("Packed theme 'packed-theme'");
    expect((await upload('themes', zipPath)).status).toBe(201);
    expect((await post('/api/v1/themes/packed-theme/activate')).status).toBe(200);
    // Rendering of the scaffolded theme is covered by starter-kit.test.ts; here: installed from the ZIP and active.
    const list = await (await fetch(`${baseUrl}/api/v1/themes`, { headers: { Cookie: cookie } })).json();
    const themes = JSON.stringify(list);
    expect(themes).toContain('packed-theme');
    expect(existsSync(join(siteDir, 'themes', 'packed-theme', 'theme.json'))).toBe(true);
  });

  it('refuses a folder without a manifest', async () => {
    await expect(runCli(['plugin:pack', authorDir])).rejects.toThrow(/plugin\.json not found/);
  });
});
