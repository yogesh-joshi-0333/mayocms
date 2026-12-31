import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { PACKAGE_DIR } from '../../src/server/config/paths.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Weak-spots quick wins G2 and G3, on the built app: files named after their content are cached for a year and text
// answers are compressed.
describe('static files: long caching for hashed names, compression for text', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const get = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
      const req = request(`${baseUrl}${path}`, { headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      req.end();
    });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-static-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' }),
    });
  }, 120_000);

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('caches admin files named after their content for a year, and the page itself normally', async () => {
    const dir = join(PACKAGE_DIR, 'dist', 'admin', 'assets');
    expect(existsSync(dir), 'the admin must be built (npm run build)').toBe(true);
    const file = readdirSync(dir).find((f) => f.endsWith('.js'))!;
    const asset = await get(`/admin-assets/assets/${file}`);
    expect(asset.status).toBe(200);
    expect(String(asset.headers['cache-control'])).toBe('public, max-age=31536000, immutable');
    const index = await get('/admin-assets/index.html');
    expect(String(index.headers['cache-control'])).not.toContain('immutable');
  });

  it('does the same for the public site\'s hashed files', async () => {
    const dir = join(PACKAGE_DIR, 'dist', 'client', 'client', '_astro');
    expect(existsSync(dir), 'the site must be built (npm run build)').toBe(true);
    const files = readdirSync(dir).filter((f) => f.endsWith('.css') || f.endsWith('.js'));
    const file = files.find((f) => /[A-Z]/.test(f)) ?? files[0]!;
    const asset = await get(`/_astro/${file}`);
    expect(asset.status).toBe(200);
    expect(String(asset.headers['cache-control'])).toBe('public, max-age=31536000, immutable');
  });

  it('still canonicalises public page addresses', async () => {
    const res = await get('/About-Us/');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/about-us');
  });

  it('compresses script files and API answers when the browser accepts it', async () => {
    const dir = join(PACKAGE_DIR, 'dist', 'admin', 'assets');
    const big = readdirSync(dir).filter((f) => f.endsWith('.js')).sort((a, b) => statSync(join(dir, a)).size - statSync(join(dir, b)).size).pop()!;
    const js = await get(`/admin-assets/assets/${big}`, { 'Accept-Encoding': 'br, gzip' });
    expect(js.headers['content-encoding']).toBe('br');
    const health = await get('/api/v1/health', { 'Accept-Encoding': 'gzip' });
    expect(health.status).toBe(200);
    expect(['gzip', undefined]).toContain(health.headers['content-encoding']); // small JSON may be below the size threshold
    expect(String(health.headers.vary ?? '')).toMatch(/accept-encoding/i);
  });
});
