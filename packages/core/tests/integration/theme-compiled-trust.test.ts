import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { activateTheme, deleteTheme, installThemeFromZip } from '../../src/server/services/themes/theme-service.js';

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

  it('deleting the theme forgets the trust, and no confirmation lets another theme type in', async () => {
    await activateTheme(conn.db, 'default', dir);
    await deleteTheme(conn.db, 'compiled', dir);
    const other = themeZip('2.0.0', RISKY, 'template');
    await expect(install(other, { confirmedSha256: sha256(other) })).rejects.toMatchObject({ name: 'ThemeError' });
  });
});
