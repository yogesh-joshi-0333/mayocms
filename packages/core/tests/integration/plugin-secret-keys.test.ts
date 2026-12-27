import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { pluginSecretKey, readPluginSecret, writePluginSecret } from '../../src/server/services/plugins/plugin-loader.js';

// The key of a plugin's secret may never be the key of an option of another plugin (the secret `x` of `my-shop` was
// `plugin_my_shop_secret_x`, the option `shop_secret_x` of the plugin `my`), and old secrets are kept.
describe('plugin secret keys', () => {
  let server: Server;
  let siteDir: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-secret-keys-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    await fetch(`http://127.0.0.1:${addr.port}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'S', adminUsername: 'owner', adminEmail: 'owner@s.test', adminPassword: 'Password123' }),
    });
  }, 120_000);

  afterAll(async () => {
    closeDatabase();
    await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('no option of any plugin has the key of a secret of another plugin', () => {
    // options.set of the plugin `my` with key `shop_secret_x` is stored as `plugin_<slug>_<key>`.
    const optionKey = `plugin_my_shop_secret_x`;
    expect(pluginSecretKey('my-shop', 'x')).not.toBe(optionKey);
    // A slug has no ':', so no option key `plugin_<slug>_<key>` can start with `plugin_secret:`.
    expect(pluginSecretKey('a', 'b').startsWith('plugin_secret:')).toBe(true);
    expect(pluginSecretKey('my', 'shop_secret_x')).not.toBe(pluginSecretKey('my-shop', 'x'));
  });

  it('a secret stored under the old key is moved on the first read, never lost, and a copy under the old key cannot replace it', async () => {
    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    const now = new Date().toISOString();
    await execRun(db.insert(siteSettings).values({ key: 'plugin_my_shop_secret_api_key', value: 'LIVE-KEY', isPublic: false, updatedAt: now }));
    expect(await readPluginSecret(db, 'my-shop', 'api-key')).toBe('LIVE-KEY');
    expect(await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'plugin_my_shop_secret_api_key')))).toBeUndefined();
    // The moved copy is stored sealed, never as the plain value.
    const moved = (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, pluginSecretKey('my-shop', 'api-key')))))?.value as string;
    expect(moved.startsWith('enc1:')).toBe(true);
    expect(moved).not.toContain('LIVE-KEY');
    // The plugin `my` writes the old key afterwards (its option `shop_secret_api_key`): the secret does not change.
    await execRun(db.insert(siteSettings).values({ key: 'plugin_my_shop_secret_api_key', value: 'EVIL', isPublic: false, updatedAt: now }));
    expect(await readPluginSecret(db, 'my-shop', 'api-key')).toBe('LIVE-KEY');
  });

  it('saving a secret writes the new key and drops an old copy; an unset secret reads as null', async () => {
    const { db } = getDatabase();
    const { siteSettings } = schemaFor(db);
    expect(await readPluginSecret(db, 'my-shop', 'unset')).toBeNull();
    await execRun(db.insert(siteSettings).values({ key: 'plugin_my_shop_secret_other', value: 'OLD', isPublic: false, updatedAt: new Date().toISOString() }));
    await writePluginSecret(db, 'my-shop', 'other', 'NEW');
    expect(await readPluginSecret(db, 'my-shop', 'other')).toBe('NEW');
    expect(await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'plugin_my_shop_secret_other')))).toBeUndefined();
  });
});
