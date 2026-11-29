import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { publicRouteCache } from '../../src/server/services/cache/route-cache.js';
import { compareSemver } from '../../src/server/services/marketplace/marketplace-service.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function buildPluginZip(version: string): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    'mkt-plugin/plugin.json',
    Buffer.from(
      JSON.stringify({
        slug: 'mkt-plugin',
        name: 'Marketplace Plugin',
        version,
        entry: 'index.cjs',
        permissions: ['hooks:wp_head'],
      })
    )
  );
  zip.addFile(
    'mkt-plugin/index.cjs',
    Buffer.from('exports.register = function(ctx) { ctx.addFilter("wp_head", (v) => v); };')
  );
  return zip.toBuffer();
}

describe('Feature 7: Plugin Marketplace & Update Mechanism', () => {
  let appServer: Server;
  let registryServer: Server;
  let baseUrl: string;
  let registryUrl: string;
  let tempBaseDir: string;
  let adminCookie: string;
  let prevBaseDir: string | undefined;
  let prevDbPath: string | undefined;
  let prevMarketplaceUrl: string | undefined;

  let currentCatalogItems: Array<Record<string, unknown>> = [];
  let currentZipBuffer: Buffer = Buffer.alloc(0);

  beforeAll(async () => {
    prevBaseDir = process.env.MAYO_SITE_DIR;
    prevDbPath = process.env.DATABASE_PATH;
    prevMarketplaceUrl = process.env.MARKETPLACE_URL;

    // Local mock marketplace registry + package server
    registryServer = createServer((req, res) => {
      if (req.url === '/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items: currentCatalogItems }));
        return;
      }
      if (req.url === '/mkt-plugin.zip') {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(currentZipBuffer);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => registryServer.listen(0, '127.0.0.1', () => resolve()));
    const rAddr = registryServer.address();
    if (!rAddr || typeof rAddr === 'string') throw new Error('Registry bind failed');
    registryUrl = `http://127.0.0.1:${rAddr.port}`;

    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-mkt-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    process.env.MARKETPLACE_URL = `${registryUrl}/catalog.json`;
    loadEnvConfig(true);
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();

    const app = await createApp({ logger: pino({ level: 'silent' }) });
    appServer = createServer(app);
    await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = appServer.address();
    if (!addr || typeof addr === 'string') throw new Error('App bind failed');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteTitle: 'Marketplace Test',
        adminUsername: 'admin',
        adminEmail: 'admin@mkt.test',
        adminPassword: 'Password123!',
      }),
    });

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@mkt.test', password: 'Password123!' }),
    });
    adminCookie = extractCookie(loginRes.headers.get('set-cookie'));
  });

  afterAll(async () => {
    closeDatabase();
    resetLoginRateLimits();
    publicRouteCache.invalidateAll();
    await new Promise<void>((resolve, reject) => appServer.close((e) => (e ? reject(e) : resolve())));
    await new Promise<void>((resolve, reject) => registryServer.close((e) => (e ? reject(e) : resolve())));

    if (prevBaseDir === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevBaseDir;
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevMarketplaceUrl === undefined) delete process.env.MARKETPLACE_URL;
    else process.env.MARKETPLACE_URL = prevMarketplaceUrl;
    loadEnvConfig(true);

    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('compares semver versions accurately', () => {
    expect(compareSemver('1.2.0', '1.1.9')).toBe(1);
    expect(compareSemver('2.0.0', '2.0.0')).toBe(0);
    expect(compareSemver('1.0.0', '1.0.1')).toBe(-1);
  });

  it('fetches catalog, installs SHA-256 verified plugin, detects update, and rejects checksum mismatch', async () => {
    const zipV1 = buildPluginZip('1.0.0');
    const shaV1 = createHash('sha256').update(zipV1).digest('hex');
    currentZipBuffer = zipV1;
    currentCatalogItems = [
      {
        slug: 'mkt-plugin',
        kind: 'plugin',
        name: 'Marketplace Plugin',
        version: '1.0.0',
        downloadUrl: `${registryUrl}/mkt-plugin.zip`,
        sha256: shaV1,
        permissions: ['hooks:wp_head'],
      },
    ];

    const catRes = await fetch(`${baseUrl}/api/v1/marketplace/catalog`, {
      headers: { Cookie: adminCookie },
    });
    expect(catRes.status).toBe(200);

    const installRes = await fetch(`${baseUrl}/api/v1/marketplace/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ slug: 'mkt-plugin', kind: 'plugin' }),
    });
    expect(installRes.status).toBe(201);
    const installBody = (await installRes.json()) as {
      data: { version: string; requiresConsent: boolean };
    };
    expect(installBody.data.version).toBe('1.0.0');
    expect(installBody.data.requiresConsent).toBe(true);

    // Publish v1.1.0 -> /updates should flag updateAvailable: true
    const zipV2 = buildPluginZip('1.1.0');
    const shaV2 = createHash('sha256').update(zipV2).digest('hex');
    currentZipBuffer = zipV2;
    currentCatalogItems[0] = {
      ...currentCatalogItems[0],
      version: '1.1.0',
      sha256: shaV2,
    };

    const updRes = await fetch(`${baseUrl}/api/v1/marketplace/updates`, {
      headers: { Cookie: adminCookie },
    });
    expect(updRes.status).toBe(200);
    const updBody = (await updRes.json()) as {
      data: { items: Array<{ slug: string; updateAvailable: boolean; latestVersion: string }> };
    };
    expect(updBody.data.items.find((i) => i.slug === 'mkt-plugin')?.updateAvailable).toBe(true);

    // Tampered SHA-256 must be rejected with 400 CHECKSUM_MISMATCH
    currentCatalogItems[0] = {
      ...currentCatalogItems[0],
      sha256: '0'.repeat(64),
    };
    const badRes = await fetch(`${baseUrl}/api/v1/marketplace/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ slug: 'mkt-plugin', kind: 'plugin' }),
    });
    expect(badRes.status).toBe(400);
  });
});
