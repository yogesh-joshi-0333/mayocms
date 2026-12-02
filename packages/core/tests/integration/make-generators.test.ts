import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { runCli } from '../../src/server/cli.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { loadSiteRoutes } from '../../src/server/site-app.js';

describe('F9: make:controller / make:middleware / make:view / make:migration', () => {
  const dirs: string[] = [];
  const newSite = () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-make-'));
    dirs.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('creates working files that routes.ts can use, and never overwrites without --force', async () => {
    const baseDir = newSite();
    const cli = (...argv: string[]) => runCli(argv, { baseDir, dbPath: join(baseDir, 'data', 'mayo.db') });

    expect(await cli('make:controller', 'ShopController')).toContain(join(baseDir, 'controllers', 'ShopController.ts'));
    expect(await cli('make:middleware', 'requireVip')).toContain(join(baseDir, 'middleware', 'requireVip.ts'));
    expect(await cli('make:view', 'shop/index')).toContain(join(baseDir, 'views', 'shop', 'index.html'));
    expect(readFileSync(join(baseDir, 'views', 'shop', 'index.html'), 'utf8')).toContain('{{title}}');

    await expect(cli('make:controller', 'ShopController')).rejects.toThrow(/already exists. Use --force/);
    writeFileSync(join(baseDir, 'views', 'shop', 'index.html'), 'custom');
    await expect(cli('make:view', 'shop/index')).rejects.toThrow(/already exists/);
    expect(readFileSync(join(baseDir, 'views', 'shop', 'index.html'), 'utf8')).toBe('custom');
    await cli('make:view', 'shop/index', '--force');
    expect(readFileSync(join(baseDir, 'views', 'shop', 'index.html'), 'utf8')).toContain('{{title}}');

    writeFileSync(
      join(baseDir, 'routes.mjs'),
      `export default [{ method: 'GET', path: '/shop', controller: 'ShopController.index', middleware: ['requireVip'] }];`
    );
    expect(await loadSiteRoutes(baseDir)).not.toBeNull();
  });

  it.each([
    ['make:controller', '../Evil'],
    ['make:controller', 'lowercase'],
    ['make:controller', 'a/B'],
    ['make:middleware', '../evil'],
    ['make:middleware', 'with-dash'],
    ['make:view', '../outside'],
    ['make:view', 'a/../../b'],
    ['make:view', '/abs'],
    ['make:view', 'C:\\\\x'],
    ['make:migration', '../x'],
    ['make:migration', 'Create Orders'],
    ['make:migration', ''],
  ])('%s rejects the name %j', async (command, name) => {
    const baseDir = newSite();
    await expect(runCli([command, name], { baseDir })).rejects.toThrow(/Invalid name/);
    expect(readdirSync(baseDir)).toEqual([]);
  });

  it('make:migration + db:migrate apply site SQL once, in order', async () => {
    const baseDir = newSite();
    const dbPath = join(baseDir, 'data', 'mayo.db');
    const cli = (...argv: string[]) => runCli(argv, { baseDir, dbPath });
    try {
      const out = await cli('make:migration', 'create_orders');
      const file = /Created (.+)$/.exec(out)![1]!;
      expect(file).toMatch(/[\\/]migrations[\\/]\d{14}_create_orders\.sql$/);
      writeFileSync(file, 'CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT NOT NULL);\n');
      writeFileSync(join(baseDir, 'migrations', '99990101000000_seed.sql'), "INSERT INTO orders (item) VALUES ('mug');\n");

      expect(await cli('db:migrate')).toMatch(/Site migrations applied: \d{14}_create_orders\.sql, 99990101000000_seed\.sql/);
      expect(await cli('db:migrate')).not.toContain('Site migrations applied');

      writeFileSync(join(baseDir, 'migrations', '99990102000000_bad.sql'), 'INSERT INTO orders (item) VALUES (1); THIS IS NOT SQL;\n');
      await expect(cli('db:migrate')).rejects.toThrow(/99990102000000_bad\.sql failed and was rolled back/);
    } finally {
      closeDatabase();
    }
    const db = new Database(dbPath, { readonly: true });
    expect(db.prepare('SELECT item FROM orders').all()).toEqual([{ item: 'mug' }]);
    expect((db.prepare('SELECT name FROM mayo_site_migrations ORDER BY name').all() as Array<{ name: string }>).length).toBe(2);
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'users'").get()).toEqual({ n: 1 });
    db.close();
    expect(existsSync(join(baseDir, 'migrations'))).toBe(true);
  });

  it('db:switch explains its usage and refuses a same-engine switch', async () => {
    const baseDir = newSite();
    const dbPath = join(baseDir, 'data', 'mayo.db');
    try {
      await expect(runCli(['db:switch'], { baseDir, dbPath })).rejects.toThrow(/Usage: mayo db:switch/);
      await expect(runCli(['db:switch', '--to', 'postgres'], { baseDir, dbPath })).rejects.toThrow(/--url/);
      await expect(runCli(['db:switch', '--to', 'sqlite'], { baseDir, dbPath })).rejects.toThrow(/already uses sqlite/);
    } finally {
      closeDatabase();
    }
  });
});
