import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { syncPluginsWithDatabase } from '../../src/server/services/plugins/plugin-loader.js';
import { checkApprovedPermissions, rememberApprovedPermissions, getPermissionNotice } from '../../src/server/services/plugins/plugin-approvals.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

describe.skipIf(!onSqlite)('a plugin runs only with the permissions that were approved (U79)', () => {
  let dir: string;
  let conn: DatabaseConnection;
  const writePlugin = (slug: string, permissions: string[], defaultActive = false) => {
    mkdirSync(join(dir, 'plugins', slug), { recursive: true });
    writeFileSync(join(dir, 'plugins', slug, 'plugin.json'), JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.js', permissions, defaultActive }));
    writeFileSync(join(dir, 'plugins', slug, 'index.js'), 'module.exports = {};');
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-approvals-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
    requireSqlite(conn);
  });
  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaultActive switches on built-in plugins only', async () => {
    writePlugin('copied-by-hand', ['posts:read'], true);
    const found = await syncPluginsWithDatabase(conn.db, dir);
    expect(found.find((p) => p.manifest.slug === 'copied-by-hand')?.isActive).toBe(false);
  });

  it('a plugin with more permissions than approved does not start, and the notice names them', async () => {
    writePlugin('grows', ['posts:read']);
    const [plugin] = (await syncPluginsWithDatabase(conn.db, dir)).filter((p) => p.manifest.slug === 'grows');
    await rememberApprovedPermissions(conn.db, 'grows', ['posts:read']);
    expect((await checkApprovedPermissions(conn.db, plugin!)).ok).toBe(true);
    writePlugin('grows', ['posts:read', 'mail:send']);
    const [changed] = (await syncPluginsWithDatabase(conn.db, dir)).filter((p) => p.manifest.slug === 'grows');
    const verdict = await checkApprovedPermissions(conn.db, changed!);
    expect(verdict.ok).toBe(false);
    expect(verdict.extra).toEqual(['mail:send']);
    expect(await getPermissionNotice(conn.db, 'grows')).toMatch(/mail:send/);
  });

  it('a site updated from an older version keeps its active plugins: the present permissions count as approved once', async () => {
    writePlugin('old-site', ['posts:read', 'storage']);
    const [plugin] = (await syncPluginsWithDatabase(conn.db, dir)).filter((p) => p.manifest.slug === 'old-site');
    expect((await checkApprovedPermissions(conn.db, plugin!)).ok).toBe(true); // nothing recorded yet: adopts
    writePlugin('old-site', ['posts:read', 'storage', 'mail:send']);
    const [changed] = (await syncPluginsWithDatabase(conn.db, dir)).filter((p) => p.manifest.slug === 'old-site');
    expect((await checkApprovedPermissions(conn.db, changed!)).ok).toBe(false); // adopted once, not again
  });

  it('fewer permissions than approved is fine', async () => {
    writePlugin('shrinks', ['posts:read']);
    await rememberApprovedPermissions(conn.db, 'shrinks', ['posts:read', 'storage']);
    const [plugin] = (await syncPluginsWithDatabase(conn.db, dir)).filter((p) => p.manifest.slug === 'shrinks');
    expect((await checkApprovedPermissions(conn.db, plugin!)).ok).toBe(true);
  });
});
