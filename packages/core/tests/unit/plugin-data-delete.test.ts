import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { deletePluginData, describePluginData } from '../../src/server/services/plugins/plugin-data.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

describe.skipIf(!onSqlite)('deleting a plugin with its data removes secrets, options, storage and private files (U79)', () => {
  let dir: string;
  let conn: DatabaseConnection;
  let raw: ReturnType<typeof requireSqlite>;
  const put = (key: string) => raw.prepare("INSERT INTO site_settings (key, value, is_public) VALUES (?, 'v', 0)").run(key);
  const has = (key: string) => !!raw.prepare('SELECT 1 FROM site_settings WHERE key = ?').get(key);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-plugin-data-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    raw = requireSqlite(conn);
    for (const slug of ['shop', 'shop-pro']) {
      put(`plugin_secret:${slug}:api-key`);
      put(`plugin_${slug}_title`);
      put(`storage_${slug}_cart`);
      mkdirSync(join(dir, 'data', 'private-files', slug), { recursive: true });
      writeFileSync(join(dir, 'data', 'private-files', slug, 'a.txt'), 'x');
    }
    put('plugin_approved_permissions:shop');
  });
  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names what a plugin keeps', async () => {
    const found = await describePluginData(conn.db, 'shop', dir);
    expect(found).toEqual({ secrets: 1, options: 1, storage: 1, files: 1 });
  });

  it('deletes only the data of that plugin, not of one whose slug starts the same', async () => {
    await deletePluginData(conn.db, 'shop', dir);
    expect(has('plugin_secret:shop:api-key')).toBe(false);
    expect(has('plugin_shop_title')).toBe(false);
    expect(has('storage_shop_cart')).toBe(false);
    expect(existsSync(join(dir, 'data', 'private-files', 'shop'))).toBe(false);
    expect(has('plugin_secret:shop-pro:api-key')).toBe(true);
    expect(has('plugin_shop-pro_title')).toBe(true);
    expect(has('storage_shop-pro_cart')).toBe(true);
    expect(existsSync(join(dir, 'data', 'private-files', 'shop-pro', 'a.txt'))).toBe(true);
  });
});
