import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Paid marketplace items: Mayo sends the licence key only to the catalog's own store, installs what the
// store returns after the usual hash and signature checks, and never shows the key again.

const KEY = 'MAYO-ABCDE-FGHJK-LMNPQ-RSTUV';

const themeZips = new Map<string, Buffer>();

function themeZip(version: string): Buffer {
  // Cache per version: a rebuilt zip can carry a different timestamp, so the catalog hash would
  // stop matching the download when the two requests cross a two-second boundary.
  let cached = themeZips.get(version);
  if (!cached) {
    const zip = new AdmZip();
    zip.addFile('paid-theme/theme.json', Buffer.from(JSON.stringify({ slug: 'paid-theme', name: 'Paid Theme', version, type: 'template' })));
    zip.addFile('paid-theme/index.html', Buffer.from('<main>{{site_title}}</main>'));
    cached = zip.toBuffer();
    themeZips.set(version, cached);
  }
  return cached;
}

describe('paid marketplace items (licence keys)', () => {
  let siteDir: string;
  let app: Server;
  let store: Server;
  let baseUrl: string;
  let storeUrl: string;
  let cookie = '';
  let version = '1.0.0';
  let downloadUrl = '';
  let badHash = false;
  const calls: Array<{ method: string; path: string; body: Record<string, string> }> = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, market: process.env.MARKETPLACE_URL, url: process.env.SITE_URL };

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1/marketplace${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text || '{}') as { data?: Record<string, unknown>; error?: { code: string; message: string } } };
  };
  const install = (licenceKey?: string) => api('POST', '/install', { slug: 'paid-theme', kind: 'theme', ...(licenceKey ? { licenceKey } : {}) });
  const catalogItem = async () => ((await api('GET', '/catalog')).json.data!.items as Array<{ licensed: boolean; buyUrl?: string }>)[0]!;

  beforeAll(async () => {
    store = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const zip = themeZip(version);
        if (req.url === '/catalog.json') {
          res.end(
            JSON.stringify({
              items: [
                {
                  slug: 'paid-theme',
                  kind: 'theme',
                  name: 'Paid Theme',
                  version,
                  price: '$39',
                  buyUrl: 'https://shop.example/buy?theme=paid-theme',
                  downloadUrl: downloadUrl || `${storeUrl}/store/download.php`,
                  sha256: badHash ? '0'.repeat(64) : createHash('sha256').update(zip).digest('hex'),
                },
              ],
            })
          );
          return;
        }
        const body = (raw ? JSON.parse(raw) : {}) as Record<string, string>;
        calls.push({ method: req.method ?? '', path: req.url ?? '', body });
        if (body.licence !== KEY) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'LICENCE_INVALID', message: 'This licence key is not valid for this theme.' } }));
          return;
        }
        if (body.action === 'deactivate') {
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(zip);
      });
    });
    await new Promise<void>((r) => store.listen(0, '127.0.0.1', () => r()));
    storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;

    siteDir = mkdtempSync(join(tmpdir(), 'mayo-licence-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MARKETPLACE_URL = `${storeUrl}/catalog.json`;
    process.env.SITE_URL = 'https://buyer.example';
    loadEnvConfig(true);
    resetRateLimiters();
    const server = await createApp({ logger: pino({ level: 'silent' }) });
    app = server.listen(0);
    await new Promise<void>((r) => app.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'L', adminUsername: 'admin', adminEmail: 'a@l.test', adminPassword: 'Password123' });
    cookie = ((await post('/api/v1/auth/login', { email: 'a@l.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r) => app.close(() => r()));
    await new Promise<void>((r) => store.close(() => r()));
    for (const [name, value] of Object.entries({ MAYO_SITE_DIR: prev.site, DATABASE_PATH: prev.db, MARKETPLACE_URL: prev.market, SITE_URL: prev.url })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('asks for a key, and passes on the store refusing a wrong one without keeping it', async () => {
    const none = await install();
    expect(none.status).toBe(402);
    expect(none.json.error?.code).toBe('LICENCE_REQUIRED');
    expect(calls).toHaveLength(0);

    const wrong = await install('MAYO-AAAAA-AAAAA-AAAAA-AAAAA');
    expect(wrong.status).toBe(403);
    expect(wrong.json.error).toMatchObject({ code: 'LICENCE_INVALID', message: 'This licence key is not valid for this theme.' });
    expect(await catalogItem()).toMatchObject({ licensed: false, buyUrl: 'https://shop.example/buy?theme=paid-theme' });
    expect((await install('<script>')).status).toBe(400);
  });

  it('installs with a valid key, keeps it out of every response, and reuses it for updates', async () => {
    const first = await install(KEY);
    expect(first.status).toBe(201);
    expect(calls.at(-1)).toEqual({ method: 'POST', path: '/store/download.php', body: { licence: KEY, slug: 'paid-theme', site: 'buyer.example' } });
    expect(first.text).not.toContain(KEY);
    expect((await api('GET', '/catalog')).text).not.toContain(KEY);
    expect(await catalogItem()).toMatchObject({ licensed: true });
    const settings = await (await fetch(`${baseUrl}/api/v1/settings`, { headers: { Cookie: cookie } })).text();
    expect(settings).not.toContain(KEY);
    // The installer made MAYO_SECRET_KEY, so the key sits sealed in the database, not in a file.
    expect(existsSync(join(siteDir, 'data', 'licences.json'))).toBe(false);

    version = '1.1.0';
    const update = await install();
    expect(update.status).toBe(201);
    expect(update.json.data).toMatchObject({ version: '1.1.0' });
  });

  it('removing the licence frees the site at the store', async () => {
    const res = await api('DELETE', '/licences/theme/paid-theme');
    expect(res.status).toBe(200);
    expect(calls.at(-1)?.body).toEqual({ action: 'deactivate', licence: KEY, slug: 'paid-theme', site: 'buyer.example' });
    expect(await catalogItem()).toMatchObject({ licensed: false });
    expect(existsSync(join(siteDir, 'themes', 'paid-theme'))).toBe(true);
  });

  it('keeps the key when the package fails its checks, so the site can be released', async () => {
    badHash = true;
    const res = await install(KEY);
    expect(res.json.error?.code).toBe('CHECKSUM_MISMATCH');
    expect(await catalogItem()).toMatchObject({ licensed: true });
    badHash = false;
  });

  it('releases the name the site was activated under, also after SITE_URL changes', async () => {
    process.env.SITE_URL = 'https://renamed.example';
    loadEnvConfig(true);
    await api('DELETE', '/licences/theme/paid-theme');
    expect(calls.at(-1)?.body).toMatchObject({ action: 'deactivate', site: 'buyer.example' });
    process.env.SITE_URL = 'https://buyer.example';
    loadEnvConfig(true);
  });

  it('a key belongs to the marketplace it was entered for', async () => {
    expect((await install(KEY)).status).toBe(201);
    const before = calls.length;
    process.env.MARKETPLACE_URL = `${storeUrl.replace('127.0.0.1', 'localhost')}/catalog.json`;
    loadEnvConfig(true);
    downloadUrl = `${storeUrl.replace('127.0.0.1', 'localhost')}/store/download.php`;
    expect((await install()).json.error?.code).toBe('LICENCE_REQUIRED');
    expect(await catalogItem()).toMatchObject({ licensed: false });
    expect(calls).toHaveLength(before);
    process.env.MARKETPLACE_URL = `${storeUrl}/catalog.json`;
    loadEnvConfig(true);
    downloadUrl = '';
  });

  it('a damaged licence file does not break the marketplace', async () => {
    writeFileSync(join(siteDir, 'data', 'licences.json'), '{ broken');
    expect(await catalogItem()).toMatchObject({ licensed: true }); // the key is in the database; the broken file is only set aside
    expect((await install(KEY)).status).toBe(201);
    expect(existsSync(join(siteDir, 'data', 'licences.json.damaged'))).toBe(true);
  });

  it('never sends a key to a host other than the catalog', async () => {
    const before = calls.length;
    downloadUrl = `http://localhost:${(store.address() as AddressInfo).port}/store/download.php`;
    const res = await install(KEY);
    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe('UNSAFE_DOWNLOAD_URL');
    expect(calls).toHaveLength(before);
    downloadUrl = '';
  });
});
