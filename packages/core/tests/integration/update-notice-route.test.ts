import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { generateMarketplaceKeypair } from '../../src/server/services/marketplace/package-signing.js';
import { canonicalManifest } from '../../src/server/services/system/updater/manifest.js';
import { resetUpdateNoticeCache } from '../../src/server/services/system/updater/notice.js';

describe('dashboard update notice (GET /api/v1/tools/update-check)', () => {
  const pair = generateMarketplaceKeypair('notice-test');
  const keys = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_UPDATE_URL', 'MAYO_MARKETPLACE_KEYS', 'MAYO_SETUP_TOKEN', 'NODE_ENV'] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  let site: string;
  let release: Server;
  let server: Server;
  let baseUrl: string;
  let cookie = '';

  const send = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...extra },
      body: body ? JSON.stringify(body) : undefined,
    });

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-notice-route-'));
    release = createServer((_req, res) => {
      const body = { version: '99.0.0', publishedAt: '2026-12-20T00:00:00.000Z', notes: 'Much better.\nSecond line.', minNode: '22.0.0', integrity: `sha512-${Buffer.alloc(64, 2).toString('base64')}`, migrations: false, keyId: pair.keyId };
      res.end(JSON.stringify({ ...body, signature: sign(null, canonicalManifest(body), createPrivateKey(pair.privateKeyPem)).toString('base64') }));
    });
    await new Promise<void>((r) => release.listen(0, '127.0.0.1', r));
    process.env.MAYO_UPDATE_URL = `http://127.0.0.1:${(release.address() as AddressInfo).port}/latest.json`;
    process.env.MAYO_MARKETPLACE_KEYS = `${pair.keyId}:${pair.publicKey}`;
    process.env.MAYO_SETUP_TOKEN = 'TEST-CODE-1234-ABCD';
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    process.env.NODE_ENV = 'test';
    resetRateLimiters();
    resetUpdateNoticeCache();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Notice', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, { 'x-mayo-setup-token': 'TEST-CODE-1234-ABCD' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    server?.close();
    await new Promise<void>((r) => release.close(() => r()));
    closeDatabase();
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    resetUpdateNoticeCache();
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('tells an admin about the newer signed release, and how this site can update', async () => {
    const res = await send('GET', '/api/v1/tools/update-check');
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    expect(data).toMatchObject({ updateAvailable: true, latest: '99.0.0', source: 'release', notes: 'Much better.\nSecond line.', canUpdateInPlace: false, supervised: false });
  });

  it('is refused without a login', async () => {
    cookie = '';
    const res = await send('GET', '/api/v1/tools/update-check');
    expect(res.status).toBe(401);
  });
});
