import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrivateKey, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { generateMarketplaceKeypair } from '../../src/server/services/marketplace/package-signing.js';
import { canonicalManifest } from '../../src/server/services/system/updater/manifest.js';

describe('mayo update commands', () => {
  const pair = generateMarketplaceKeypair('cli-test');
  let site: string;
  let release: Server;
  let version = '99.0.0';
  const prev = { url: process.env.MAYO_UPDATE_URL, keys: process.env.MAYO_MARKETPLACE_KEYS, env: process.env.NODE_ENV };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-update-cli-'));
    release = createServer((_req, res) => {
      const body = { version, publishedAt: '2026-12-20T00:00:00.000Z', notes: 'Better things.', minNode: '22.0.0', integrity: `sha512-${Buffer.alloc(64, 1).toString('base64')}`, migrations: false, keyId: pair.keyId };
      const signature = sign(null, canonicalManifest(body), createPrivateKey(pair.privateKeyPem)).toString('base64');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ...body, signature }));
    });
    await new Promise<void>((r) => release.listen(0, '127.0.0.1', r));
    process.env.MAYO_UPDATE_URL = `http://127.0.0.1:${(release.address() as AddressInfo).port}/latest.json`;
    process.env.MAYO_MARKETPLACE_KEYS = `${pair.keyId}:${pair.publicKey}`;
    process.env.NODE_ENV = 'test';
  });

  afterAll(async () => {
    await new Promise<void>((r) => release.close(() => r()));
    for (const [k, v] of [['MAYO_UPDATE_URL', prev.url], ['MAYO_MARKETPLACE_KEYS', prev.keys], ['NODE_ENV', prev.env]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    closeDatabase();
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const run = (args: string[]) => runCli(args, { baseDir: site, dbPath: join(site, 'data', 'mayo.db') });

  it('update:status says nothing is in progress', async () => {
    expect(await run(['update:status'])).toMatch(/Update state: idle[\s\S]*No earlier versions/);
  });

  it('update:check shows a newer signed release', async () => {
    expect(await run(['update:check'])).toMatch(/Mayo 99\.0\.0 is available[\s\S]*Better things\.[\s\S]*mayo update/);
  });

  it('update:check says up to date when the release is not newer', async () => {
    version = '0.0.1';
    expect(await run(['update:check'])).toMatch(/is up to date/);
    version = '99.0.0';
  });

  it('update refuses a site that is not a package install, before touching anything', async () => {
    await expect(run(['update', '--yes'])).rejects.toThrow(/git pull/);
  });

  it('update:rollback needs a snapshot name and rejects unknown ones', async () => {
    await expect(run(['update:rollback'])).rejects.toThrow(/Usage/);
    await expect(run(['update:rollback', '../x', '--yes'])).rejects.toThrow(/no longer available/);
  });
});
