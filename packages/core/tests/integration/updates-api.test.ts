import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { generateMarketplaceKeypair } from '../../src/server/services/marketplace/package-signing.js';
import { canonicalManifest } from '../../src/server/services/system/updater/manifest.js';
import { resetUpdateNoticeCache } from '../../src/server/services/system/updater/notice.js';

describe('Admin → Updates API (/api/v1/tools/updates)', () => {
  const pair = generateMarketplaceKeypair('updates-api');
  const envKeys = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_UPDATE_URL', 'MAYO_MARKETPLACE_KEYS', 'MAYO_SETUP_TOKEN', 'NODE_ENV', 'MAYO_SUPERVISED'] as const;
  const prev = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  let site: string;
  let release: Server;
  let server: Server;
  let baseUrl: string;
  let cookie = '';

  const send = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookie ? { Cookie: cookie } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (res: Response) => (await res.json()) as { data?: Record<string, any>; error?: { code: string } };
  const stateFile = () => join(site, 'data', 'updates', 'state.json');

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-updates-api-'));
    release = createServer((_req, res) => {
      const body = { version: '99.0.0', publishedAt: '2026-12-20T00:00:00.000Z', notes: 'Big.', minNode: '22.0.0', integrity: `sha512-${Buffer.alloc(64, 4).toString('base64')}`, migrations: true, keyId: pair.keyId };
      res.end(JSON.stringify({ ...body, signature: sign(null, canonicalManifest(body), createPrivateKey(pair.privateKeyPem)).toString('base64') }));
    });
    await new Promise<void>((r) => release.listen(0, '127.0.0.1', r));
    Object.assign(process.env, {
      MAYO_UPDATE_URL: `http://127.0.0.1:${(release.address() as AddressInfo).port}/latest.json`,
      MAYO_MARKETPLACE_KEYS: `${pair.keyId}:${pair.publicKey}`,
      MAYO_SETUP_TOKEN: 'TEST-CODE-1234-ABCD',
      MAYO_SITE_DIR: site,
      DATABASE_PATH: join(site, 'data', 'mayo.db'),
      NODE_ENV: 'test',
    });
    delete process.env.MAYO_SUPERVISED;
    resetRateLimiters();
    resetUpdateNoticeCache();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Updates', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    }, { 'x-mayo-setup-token': 'TEST-CODE-1234-ABCD' });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    server?.close();
    await new Promise<void>((r) => release.close(() => r()));
    closeDatabase();
    for (const k of envKeys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    resetUpdateNoticeCache();
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows the release, the state and the saved versions to a super-admin', async () => {
    const res = await send('GET', '/api/v1/tools/updates?refresh=1');
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ canAct: false, snapshots: [], state: { status: 'idle' }, notice: { updateAvailable: true, latest: '99.0.0', source: 'release' } });
  });

  it('refuses to update or roll back from the admin when the site cannot (not installed from npm / not supervised)', async () => {
    const install = await send('POST', '/api/v1/tools/updates/install', {});
    expect(install.status).toBe(409);
    expect((await json(install)).error?.code).toBe('NOT_A_PACKAGE_INSTALL');
    const rollback = await send('POST', '/api/v1/tools/updates/rollback', { snapshotId: '0.1.0-1000000000', restoreDatabase: false });
    expect(rollback.status).toBe(409);
    expect(existsSync(stateFile())).toBe(false);
  });

  describe('on a supervised npm install', () => {
    beforeAll(() => {
      writeFileSync(join(site, 'package.json'), JSON.stringify({ name: 'my-site', dependencies: { mayocms: '0.1.0' } }));
      mkdirSync(join(site, 'node_modules', 'mayocms'), { recursive: true });
      writeFileSync(join(site, 'node_modules', 'mayocms', 'package.json'), JSON.stringify({ name: 'mayocms', version: '0.1.0' }));
      process.env.MAYO_SUPERVISED = '1';
    });

    it('records an update request for the supervisor and refuses a second', async () => {
      const first = await send('POST', '/api/v1/tools/updates/install', {});
      expect(first.status).toBe(202);
      expect((await json(first)).data?.version).toBe('99.0.0');
      expect(JSON.parse(readFileSync(stateFile(), 'utf8'))).toMatchObject({ status: 'update-requested', requested: { kind: 'update', version: '99.0.0' } });
      const second = await send('POST', '/api/v1/tools/updates/install', {});
      expect(second.status).toBe(409);
      expect((await json(second)).error?.code).toBe('BUSY');
    });

    it('rejects a rollback body that is not exactly what is expected, and unknown versions', async () => {
      writeFileSync(stateFile(), JSON.stringify({ status: 'idle', history: [] }));
      expect((await send('POST', '/api/v1/tools/updates/rollback', { snapshotId: '0.1.0-1000000000' })).status).toBe(400);
      expect((await send('POST', '/api/v1/tools/updates/rollback', { snapshotId: '0.1.0-1000000000', restoreDatabase: true, extra: 1 })).status).toBe(400);
      expect((await send('POST', '/api/v1/tools/updates/rollback', { snapshotId: '../../x', restoreDatabase: false })).status).toBe(404);
    });

    it('reports that the site can act, while the request waits', async () => {
      const { data } = await json(await send('GET', '/api/v1/tools/updates'));
      expect(data?.canAct).toBe(true);
    });
  });

  it('is refused without a login', async () => {
    cookie = '';
    expect((await send('GET', '/api/v1/tools/updates')).status).toBe(401);
    expect((await send('POST', '/api/v1/tools/updates/install', {})).status).toBe(401);
  });
});
