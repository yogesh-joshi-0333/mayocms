import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import { runCli } from '../../src/server/cli.js';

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
    // No trusted publisher keys configured: hash-only install, reported as unsigned.
    expect((installBody.data as { signedBy?: unknown }).signedBy).toBeNull();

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
  // B12/M2: Ed25519 package signatures from trusted publisher keys.
  it('requires a valid signature from a trusted key once publisher keys are configured', async () => {
    const keygen = async (id: string) => {
      const out = await runCli(['marketplace:keygen', id]);
      const entry = /MAYO_MARKETPLACE_KEYS: (\S+)/.exec(out)![1]!;
      const keyFile = join(tempBaseDir, `${id}.pem`);
      writeFileSync(keyFile, out.slice(out.indexOf('-----BEGIN')));
      return { entry, keyFile };
    };
    const trusted = await keygen('trusted-pub');
    const untrusted = await keygen('other-pub');
    const zipFile = join(tempBaseDir, 'signed.zip');
    const signWith = async (zip: Buffer, keyFile: string) => {
      writeFileSync(zipFile, zip);
      const out = await runCli(['marketplace:sign', zipFile, '--key', keyFile]);
      return { sha256: /sha256: (\S+)/.exec(out)![1]!, signature: /signature: (\S+)/.exec(out)![1]! };
    };
    const install = async () => {
      const res = await fetch(`${baseUrl}/api/v1/marketplace/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ slug: 'mkt-plugin', kind: 'plugin' }),
      });
      const json = (await res.json()) as { data?: { signedBy: string | null }; error?: { code: string } };
      return { status: res.status, code: json.error?.code, signedBy: json.data?.signedBy };
    };
    const publish = (zip: Buffer, extra: Record<string, unknown>) => {
      currentZipBuffer = zip;
      currentCatalogItems = [{
        slug: 'mkt-plugin', kind: 'plugin', name: 'Marketplace Plugin', version: '2.0.0',
        downloadUrl: `${registryUrl}/mkt-plugin.zip`, sha256: createHash('sha256').update(zip).digest('hex'),
        permissions: ['hooks:wp_head'], ...extra,
      }];
    };

    const prevKeys = process.env.MAYO_MARKETPLACE_KEYS;
    process.env.MAYO_MARKETPLACE_KEYS = trusted.entry;
    loadEnvConfig(true);
    try {
      const zip = buildPluginZip('2.0.0');
      const good = await signWith(zip, trusted.keyFile);
      expect(good.sha256).toBe(createHash('sha256').update(zip).digest('hex'));

      // Missing signature
      publish(zip, {});
      expect(await install()).toMatchObject({ status: 400, code: 'SIGNATURE_REQUIRED' });

      // Signed by a key this site does not trust
      const other = await signWith(zip, untrusted.keyFile);
      publish(zip, { signature: other.signature, publisherKeyId: 'other-pub' });
      expect(await install()).toMatchObject({ status: 400, code: 'UNTRUSTED_PUBLISHER' });
      // ...or claiming the trusted key id
      publish(zip, { signature: other.signature, publisherKeyId: 'trusted-pub' });
      expect(await install()).toMatchObject({ status: 400, code: 'INVALID_SIGNATURE' });

      // Tampered package (catalog hash updated to match, signature is not)
      publish(buildPluginZip('2.0.1'), { signature: good.signature, publisherKeyId: 'trusted-pub' });
      expect(await install()).toMatchObject({ status: 400, code: 'INVALID_SIGNATURE' });

      // Valid
      publish(zip, { signature: good.signature, publisherKeyId: 'trusted-pub' });
      const catRes = await fetch(`${baseUrl}/api/v1/marketplace/catalog`, { headers: { Cookie: adminCookie } });
      const cat = (await catRes.json()) as { data: { items: Array<{ signedBy: string | null }> } };
      expect(cat.data.items[0]?.signedBy).toBe('trusted-pub');
      expect(await install()).toMatchObject({ status: 201, signedBy: 'trusted-pub' });

      // A compiled theme always fails the code scan: the trusted signature is what lets it in, and it activates without a question.
      const themeZip = new AdmZip();
      themeZip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'mkt-compiled', name: 'Compiled', version: '1.0.0', type: 'astro-ssr' })));
      themeZip.addFile('server/entry.mjs', Buffer.from("import { exec } from 'node:child_process';\nexport const handler = (_req, res) => res.end(typeof exec);"));
      const themeBuffer = themeZip.toBuffer();
      const themeSignature = await signWith(themeBuffer, trusted.keyFile);
      publish(themeBuffer, { slug: 'mkt-compiled', kind: 'theme', name: 'Compiled', version: '1.0.0', permissions: [], signature: themeSignature.signature, publisherKeyId: 'trusted-pub' });
      const post = (path: string, body: unknown) =>
        fetch(`${baseUrl}/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }, body: JSON.stringify(body) });
      expect((await post('/marketplace/install', { slug: 'mkt-compiled', kind: 'theme' })).status).toBe(201);
      expect((await post('/themes/mkt-compiled/activate', {})).status).toBe(200);
      expect((await post('/themes/default/activate', {})).status).toBe(200);
    } finally {
      if (prevKeys === undefined) delete process.env.MAYO_MARKETPLACE_KEYS;
      else process.env.MAYO_MARKETPLACE_KEYS = prevKeys;
      loadEnvConfig(true);
    }
  });

  it('rejects a malformed MAYO_MARKETPLACE_KEYS value at startup', () => {
    const prevKeys = process.env.MAYO_MARKETPLACE_KEYS;
    process.env.MAYO_MARKETPLACE_KEYS = 'broken:AAAA';
    try {
      expect(() => loadEnvConfig(true)).toThrowError(/MAYO_MARKETPLACE_KEYS: key "broken" is not a valid Ed25519 public key/);
    } finally {
      if (prevKeys === undefined) delete process.env.MAYO_MARKETPLACE_KEYS;
      else process.env.MAYO_MARKETPLACE_KEYS = prevKeys;
      loadEnvConfig(true);
    }
  });
});
