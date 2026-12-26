import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execAll } from '../../src/server/db/async-adapter.js';
import { licences } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// With MAYO_SECRET_KEY set, licence keys live sealed in the database (so hosts without a disk and every copy of
// Mayo share them), and keys left in the old file are moved there once.

const KEY = 'MAYO-ABCDE-FGHJK-LMNPQ-RSTUV';
const OLD_KEY = 'MAYO-OLDOL-DOLDO-LDOLD-OLDOL';

function themeZip(): Buffer {
  const zip = new AdmZip();
  zip.addFile('paid-theme/theme.json', Buffer.from(JSON.stringify({ slug: 'paid-theme', name: 'Paid Theme', version: '1.0.0', type: 'template' })));
  zip.addFile('paid-theme/index.html', Buffer.from('<main>{{site_title}}</main>'));
  return zip.toBuffer();
}

describe('licence keys in the database', () => {
  let siteDir: string;
  let app: Server;
  let store: Server;
  let baseUrl: string;
  let cookie = '';
  let storeUrl = '';
  const sent: string[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, market: process.env.MARKETPLACE_URL, url: process.env.SITE_URL, key: process.env.MAYO_SECRET_KEY };

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1/marketplace${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text || '{}') as { data?: { items?: Array<{ licensed: boolean }> } } };
  };
  const rows = () => execAll(getDatabase(process.env.DATABASE_PATH).db.select().from(licences));

  beforeAll(async () => {
    const zip = themeZip(); // once: a ZIP holds the time it was made, so a second one can have another checksum
    store = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.url === '/catalog.json') {
          res.end(JSON.stringify({ items: [{ slug: 'paid-theme', kind: 'theme', name: 'Paid Theme', version: '1.0.0', price: '$39', buyUrl: 'https://shop.example/buy', downloadUrl: `${storeUrl}/store/download.php`, sha256: createHash('sha256').update(zip).digest('hex') }] }));
          return;
        }
        const body = (raw ? JSON.parse(raw) : {}) as { licence?: string };
        sent.push(body.licence ?? '');
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(zip);
      });
    });
    await new Promise<void>((r) => store.listen(0, '127.0.0.1', () => r()));
    storeUrl = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;

    siteDir = mkdtempSync(join(tmpdir(), 'mayo-licence-db-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MARKETPLACE_URL = `${storeUrl}/catalog.json`;
    process.env.SITE_URL = 'https://buyer.example';
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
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
    for (const [name, value] of Object.entries({ MAYO_SITE_DIR: prev.site, DATABASE_PATH: prev.db, MARKETPLACE_URL: prev.market, SITE_URL: prev.url, MAYO_SECRET_KEY: prev.key })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('moves a key from the old file into the table, sealed, once', async () => {
    mkdirSync(join(siteDir, 'data'), { recursive: true });
    writeFileSync(join(siteDir, 'data', 'licences.json'), JSON.stringify({ 'theme:paid-theme': { key: OLD_KEY, origin: storeUrl, site: 'buyer.example' } }));
    const catalog = await api('GET', '/catalog');
    expect(catalog.json.data?.items?.[0]?.licensed).toBe(true);
    expect(existsSync(join(siteDir, 'data', 'licences.json'))).toBe(false);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.sealedKey).toMatch(/^v1:/);
    expect(JSON.stringify(stored)).not.toContain(OLD_KEY);
    expect(catalog.text).not.toContain(OLD_KEY);
  });

  it('installs with the stored key, and a new key replaces it without touching the disk', async () => {
    const used = await api('POST', '/install', { slug: 'paid-theme', kind: 'theme' });
    expect(used.status).toBe(201);
    expect(sent.at(-1)).toBe(OLD_KEY);
    const again = await api('POST', '/install', { slug: 'paid-theme', kind: 'theme', licenceKey: KEY });
    expect(again.status).toBe(201);
    expect(sent.at(-1)).toBe(KEY);
    expect(existsSync(join(siteDir, 'data', 'licences.json'))).toBe(false);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(KEY);
  });

  it('removing the licence deletes the row; a changed secret means the key is asked for again', async () => {
    process.env.MAYO_SECRET_KEY = 'another-secret-key-that-is-long-enough-98765';
    expect((await api('GET', '/catalog')).json.data?.items?.[0]?.licensed).toBe(true); // the row is there...
    expect((await api('POST', '/install', { slug: 'paid-theme', kind: 'theme' })).status).toBe(402); // ...but cannot be opened
    expect((await api('DELETE', '/licences/theme/paid-theme')).status).toBe(200);
    expect(await rows()).toHaveLength(0);
  });
});
