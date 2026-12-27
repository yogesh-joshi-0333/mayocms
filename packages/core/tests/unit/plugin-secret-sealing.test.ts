import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { closeDatabase, createDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { execGet, execRun } from '../../src/server/db/async-adapter.js';
import { pluginSecretKey, readPluginSecret, writePluginSecret, openPluginSecret } from '../../src/server/services/plugins/plugin-loader.js';
import { rotateSecrets } from '../../src/server/services/ai/secret-rotation.js';

const OLD = 'old-key-old-key-old-key-old-key-0123456789';
const NEW = 'new-key-new-key-new-key-new-key-9876543210';

// Plugin secrets are stored sealed with AES-GCM (bound to plugin and name) and are re-sealed by `mayo secrets:rotate`.
describe('plugin secret sealing', () => {
  let dir: string;
  const saved = { key: process.env.MAYO_SECRET_KEY, prev: process.env.MAYO_SECRET_KEY_PREVIOUS, db: process.env.DATABASE_PATH, url: process.env.DATABASE_URL, client: process.env.DATABASE_CLIENT };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-plugin-seal-'));
    process.env.DATABASE_PATH = join(dir, 'mayo.db');
    delete process.env.DATABASE_URL;
    process.env.DATABASE_CLIENT = 'sqlite';
    closeDatabase();
    const c = createDatabase(process.env.DATABASE_PATH);
    runMigrations(c.db);
    c.close();
    process.env.MAYO_SECRET_KEY = OLD;
    delete process.env.MAYO_SECRET_KEY_PREVIOUS;
  });

  afterEach(() => {
    closeDatabase();
    for (const [k, v] of [['MAYO_SECRET_KEY', saved.key], ['MAYO_SECRET_KEY_PREVIOUS', saved.prev], ['DATABASE_PATH', saved.db], ['DATABASE_URL', saved.url], ['DATABASE_CLIENT', saved.client]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const stored = async (db: ReturnType<typeof getDatabase>['db'], slug: string, name: string) => {
    const { siteSettings } = schemaFor(db);
    return (await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, pluginSecretKey(slug, name)))))?.value;
  };

  it('the database never holds the plain value, and the plugin reads it back', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await writePluginSecret(db, 'shop', 'api-key', 'sk-live-123');
    const raw = await stored(db, 'shop', 'api-key');
    expect(raw).toMatch(/^enc1:v1:/);
    expect(raw).not.toContain('sk-live-123');
    expect(await readPluginSecret(db, 'shop', 'api-key')).toBe('sk-live-123');
  });

  it('a sealed value cannot be opened as another plugin or secret name', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await writePluginSecret(db, 'shop', 'api-key', 'sk-live-123');
    const raw = (await stored(db, 'shop', 'api-key'))!;
    expect(() => openPluginSecret('other', 'api-key', raw)).toThrow();
    expect(() => openPluginSecret('shop', 'other-name', raw)).toThrow();
  });

  it('a plain value written before sealing existed still reads', async () => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const { siteSettings } = schemaFor(db);
    await execRun(db.insert(siteSettings).values({ key: pluginSecretKey('shop', 'old'), value: 'plain-old', isPublic: false, updatedAt: new Date().toISOString() }));
    expect(await readPluginSecret(db, 'shop', 'old')).toBe('plain-old');
  });

  it('without MAYO_SECRET_KEY the value is kept as before (nothing is lost)', async () => {
    delete process.env.MAYO_SECRET_KEY;
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await writePluginSecret(db, 'shop', 'k', 'v1');
    expect(await stored(db, 'shop', 'k')).toBe('v1');
    expect(await readPluginSecret(db, 'shop', 'k')).toBe('v1');
  });

  it('secrets:rotate re-seals them under the new key and seals plain ones', async () => {
    const conn = getDatabase(process.env.DATABASE_PATH);
    const { db } = conn;
    const { siteSettings } = schemaFor(db);
    await writePluginSecret(db, 'shop', 'api-key', 'sk-live-123');
    await execRun(db.insert(siteSettings).values({ key: pluginSecretKey('shop', 'plain'), value: 'was-plain', isPublic: false, updatedAt: new Date().toISOString() }));
    process.env.MAYO_SECRET_KEY = NEW;
    process.env.MAYO_SECRET_KEY_PREVIOUS = OLD;
    const report = await rotateSecrets(conn);
    expect(report.unreadable).toEqual([]);
    expect(report.rotated).toBe(2);
    delete process.env.MAYO_SECRET_KEY_PREVIOUS;
    expect(await readPluginSecret(db, 'shop', 'api-key')).toBe('sk-live-123');
    expect(await readPluginSecret(db, 'shop', 'plain')).toBe('was-plain');
    expect(await stored(db, 'shop', 'plain')).toMatch(/^enc1:/);
  });
});
