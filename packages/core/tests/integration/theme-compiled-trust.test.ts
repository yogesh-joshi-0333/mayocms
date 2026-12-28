import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { activateTheme, deleteTheme, installThemeFromZip, rollbackTheme } from '../../src/server/services/themes/theme-service.js';

const RISKY = "import { exec } from 'node:child_process';\nexport const handler = (_req, res) => res.end(typeof exec);";
const CLEAN = 'export const handler = (_req, res) => res.end("ok");';
const themeZip = (version: string, code = RISKY, type = 'astro-ssr') => {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'compiled', name: 'Compiled', version, type })));
  zip.addFile('server/entry.mjs', Buffer.from(code));
  return zip.toBuffer();
};
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const needsConfirmation = { code: 'THEME_NEEDS_CONFIRMATION', httpStatus: 409 };

describe('compiled themes the scanner blocks', () => {
  let dir: string;
  let conn: DatabaseConnection;
  const install = (zip: Buffer, options = {}) => installThemeFromZip(conn.db, zip, dir, { allowServerCode: true, ...options });
  const activate = (options = {}) => activateTheme(conn.db, 'compiled', dir, options);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-theme-trust-'));
    conn = createDatabase(':memory:');
    runMigrations(conn.db);
  });
  afterAll(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('needs a confirmation of exactly this file', async () => {
    const one = themeZip('1.0.0');
    await expect(install(one)).rejects.toMatchObject({ ...needsConfirmation, details: { sha256: sha256(one) } });
    await expect(install(themeZip('1.0.1'), { confirmedSha256: sha256(one) })).rejects.toMatchObject(needsConfirmation);
    await install(one, { confirmedSha256: sha256(one) });
    expect((await activate()).version).toBe('1.0.0');
  });

  it('a signature from a trusted publisher replaces the confirmation', async () => {
    await install(themeZip('1.1.0'), { signedBy: 'trusted-pub' });
    expect((await activate()).version).toBe('1.1.0');
  });

  it('files that got their risky code without a confirmation are asked about when activated', async () => {
    await install(themeZip('1.2.0', CLEAN)); // forgets the earlier trust
    writeFileSync(join(dir, 'themes', 'compiled', 'server', 'entry.mjs'), RISKY);
    await expect(activate()).rejects.toMatchObject(needsConfirmation);
    await activate({ confirmRisk: true });
    await activate(); // asked once
  });

  it('a warning-only compiled theme installs and activates without any confirmation', async () => {
    const warn = themeZip('1.3.0', "export const handler = (_req, res) => res.end(process.env.HOME ?? 'ok');");
    const installed = await install(warn); // no confirmedSha256: warnings alone never ask
    expect(installed.security?.status).toBe('warning');
    expect((await activate()).version).toBe('1.3.0');
  });

  it('rolling back to a risky copy nobody confirmed asks first; the current trust does not cover it', async () => {
    // A confirmed risky current version, then a clean update: the kept copy keeps its own trust,
    // so going back to it needs no new confirmation...
    const risky = themeZip('2.1.0');
    await install(risky, { confirmedSha256: sha256(risky) });
    await install(themeZip('2.2.0', CLEAN));
    expect((await rollbackTheme(conn.db, 'compiled', dir)).version).toBe('2.1.0');
    expect((await activate()).version).toBe('2.1.0');
    // ...and forward again to the clean version, whose (empty) trust travelled with it.
    expect((await rollbackTheme(conn.db, 'compiled', dir)).version).toBe('2.2.0');

    // Now plant a risky kept copy by hand: no trust was ever recorded for these files.
    const prevDir = join(dir, 'themes', '.previous', 'compiled');
    mkdirSync(join(prevDir, 'server'), { recursive: true });
    writeFileSync(join(prevDir, 'theme.json'), JSON.stringify({ slug: 'compiled', name: 'Compiled', version: '2.0.0', type: 'astro-ssr' }));
    writeFileSync(join(prevDir, 'server', 'entry.mjs'), RISKY);
    await expect(rollbackTheme(conn.db, 'compiled', dir)).rejects.toMatchObject(needsConfirmation);
    // Nothing moved: the clean version is still installed and active.
    expect((await activate()).version).toBe('2.2.0');
    // A super-admin confirmation restores it, and the consent is then recorded for those files.
    expect((await rollbackTheme(conn.db, 'compiled', dir, { confirmRisk: true })).version).toBe('2.0.0');
    expect((await activate()).version).toBe('2.0.0');
    // Forward to the clean version and back again: both trusts travelled with their files.
    expect((await rollbackTheme(conn.db, 'compiled', dir)).version).toBe('2.2.0');
    expect((await rollbackTheme(conn.db, 'compiled', dir)).version).toBe('2.0.0');
  });

  it('rolling back to a blocked non-compiled copy is refused even with confirmation', async () => {
    const prevDir = join(dir, 'themes', '.previous', 'compiled');
    writeFileSync(join(prevDir, 'theme.json'), JSON.stringify({ slug: 'compiled', name: 'Compiled', version: '1.9.0', type: 'template' }));
    writeFileSync(join(prevDir, 'server', 'entry.mjs'), RISKY);
    await expect(rollbackTheme(conn.db, 'compiled', dir, { confirmRisk: true })).rejects.toMatchObject({
      code: 'SECURITY_VIOLATION',
      httpStatus: 403,
    });
    expect((await activate()).version).toBe('2.0.0');
  });

  it('deleting the theme forgets the trust, and no confirmation lets another theme type in', async () => {
    await activateTheme(conn.db, 'default', dir);
    await deleteTheme(conn.db, 'compiled', dir);
    const other = themeZip('2.0.0', RISKY, 'template');
    await expect(install(other, { confirmedSha256: sha256(other) })).rejects.toMatchObject({ name: 'ThemeError' });
  });
});
