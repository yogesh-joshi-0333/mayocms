import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, createDatabase, requireSqlite } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  checkSiteTransfer,
  exportSiteTransfer,
  importSiteTransfer,
  siteOrigin,
  targetHasContent,
} from '../../src/server/services/db/site-transfer.js';
import { onSqlite } from '../helpers/dialect.js';

// HO14 (task 23): one file moves the site; sessions, tokens and keys never travel.
describe.skipIf(!onSqlite)('site transfer (HO14)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-site-transfer-'));
    closeDatabase();
  });
  afterEach(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it('exports, strips secrets, imports to a fresh site and rewrites the address', async () => {
    const siteA = join(dir, 'a');
    mkdirSync(join(siteA, 'uploads'), { recursive: true });
    mkdirSync(join(siteA, 'themes', 'mine'), { recursive: true });
    writeFileSync(join(siteA, 'uploads', 'pic.webp'), 'PIC');
    writeFileSync(join(siteA, 'themes', 'mine', 'theme.json'), '{"slug":"mine"}');
    writeFileSync(join(siteA, 'themes', 'mine', '.env'), 'SECRET=1');
    const connA = createDatabase(join(dir, 'a.db'));
    runMigrations(connA.db);
    const db = requireSqlite(connA);
    db.prepare("INSERT INTO roles (id, name) VALUES ('super-admin', 'Super') ON CONFLICT(id) DO NOTHING").run();
    db.prepare(
      "INSERT INTO users (id, username, email, password_hash, display_name, role_id) VALUES ('u1','owner','o@example.test','hash','Owner','super-admin')",
    ).run();
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES ('sess1','u1','2999-01-01')").run();
    db.prepare("INSERT INTO site_settings (key, value) VALUES ('site_url','https://old.example.test')").run();
    db.prepare("INSERT INTO site_settings (key, value) VALUES ('smtp_password','hunter2')").run();
    const kept = ['plugin_contact_recipient', 'post_scheduled_change:p1', 'post_assignment:p1'];
    const left = ['plugin_contact_api_key', 'plugin_approved_permissions:contact', 'post_lock:p1', 'preview_secret'];
    for (const key of [...kept, ...left]) db.prepare('INSERT INTO site_settings (key, value) VALUES (?, ?)').run(key, 'v');
    db.prepare("INSERT INTO licences (id, origin, site, sealed_key, updated_at) VALUES ('theme:x','m','old','sealed','2026-01-01')").run();

    const out = join(dir, 'site.zip');
    const made = await exportSiteTransfer({ conn: connA, siteDir: siteA, outFile: out, sourceUrl: 'https://old.example.test/' });
    expect(made.manifest.stripped).toMatchObject({ sessions: 1, licences: 1, site_settings: 1 + left.length });
    expect(readFileSync(out).includes('hunter2')).toBe(false);
    expect(readFileSync(out).includes('sess1')).toBe(false);
    expect((await checkSiteTransfer(out)).parts.map((p) => p.name)).not.toContain('files/themes/mine/.env');
    connA.close();
    closeDatabase();

    const siteB = join(dir, 'b');
    mkdirSync(siteB, { recursive: true });
    const connB = createDatabase(join(dir, 'b.db')); // a new host: no tables yet
    expect(await targetHasContent(connB)).toBe(false);
    const done = await importSiteTransfer({
      conn: connB, siteDir: siteB, backupsDir: join(dir, 'backups'), file: out,
      targetUrl: 'https://new.example.test',
    });
    expect(done.files).toBe(2);
    expect(done.safetyBackup).toBeTruthy();
    const dbB = requireSqlite(connB);
    expect(dbB.prepare('SELECT username FROM users').all()).toEqual([{ username: 'owner' }]);
    expect(dbB.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
    expect(dbB.prepare("SELECT value FROM site_settings WHERE key='site_url'").get()).toEqual({ value: 'https://new.example.test' });
    expect(dbB.prepare("SELECT COUNT(*) AS n FROM site_settings WHERE key='smtp_password'").get()).toEqual({ n: 0 });
    const keys = (dbB.prepare('SELECT key FROM site_settings').all() as Array<{ key: string }>).map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(kept));
    for (const key of left) expect(keys).not.toContain(key);
    expect(readFileSync(join(siteB, 'uploads', 'pic.webp'), 'utf8')).toBe('PIC');
    expect(existsSync(join(siteB, 'themes', 'mine', '.env'))).toBe(false);
    expect(await targetHasContent(connB)).toBe(true);
    connB.close();
  });

  it('locks with a passphrase and refuses a damaged file before writing', async () => {
    const site = join(dir, 's');
    mkdirSync(site, { recursive: true });
    const conn = createDatabase(join(dir, 's.db'));
    runMigrations(conn.db);
    const out = join(dir, 'locked.zip.enc');
    await exportSiteTransfer({ conn, siteDir: site, outFile: out, passphrase: 'correct horse' });
    await expect(checkSiteTransfer(out)).rejects.toMatchObject({ code: 'NEEDS_PASSPHRASE' });
    await expect(checkSiteTransfer(out, 'wrong wrong')).rejects.toThrow();
    expect((await checkSiteTransfer(out, 'correct horse')).encrypted).toBe(true);
    const plain = join(dir, 'plain.zip');
    await exportSiteTransfer({ conn, siteDir: site, outFile: plain });
    const bytes = readFileSync(plain);
    bytes[bytes.length - 30] = bytes[bytes.length - 30]! ^ 0xff;
    writeFileSync(plain, bytes);
    await expect(checkSiteTransfer(plain)).rejects.toThrow();
    conn.close();
  });

  it('siteOrigin normalises and refuses non-web addresses', () => {
    expect(siteOrigin('example.test/path')).toBe('https://example.test');
    expect(siteOrigin('http://localhost:4444/setup')).toBe('http://localhost:4444');
    expect(siteOrigin('javascript:alert(1)')).toBeNull();
    expect(siteOrigin('')).toBeNull();
  });
});
