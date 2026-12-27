import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { installThemeFromZip, listInstalledThemes } from '../../src/server/services/themes/theme-service.js';

// `builtin` is the type of the theme that ships with the CMS. An uploaded package may not claim it.
const zipOf = (type: string) => {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'claims-builtin', name: 'Claims builtin', version: '1.0.0', type })));
  zip.addFile('index.html', Buffer.from('<p>hi</p>'));
  return zip.toBuffer();
};

describe('theme upload and the builtin type', () => {
  let dir: string;
  let conn: DatabaseConnection;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-theme-builtin-'));
    conn = createDatabase(':memory:');
    runMigrations(conn.db);
  });
  afterAll(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('refuses a package that says it is builtin and installs nothing', async () => {
    await expect(installThemeFromZip(conn.db, zipOf('builtin'), dir, { allowServerCode: true })).rejects.toMatchObject({ code: 'INVALID_THEME_MANIFEST' });
    expect((await listInstalledThemes(conn.db, dir)).some((t) => t.slug === 'claims-builtin')).toBe(false);
  });

  it('still installs a template theme', async () => {
    await installThemeFromZip(conn.db, zipOf('template'), dir, { allowServerCode: true });
    expect((await listInstalledThemes(conn.db, dir)).find((t) => t.slug === 'claims-builtin')?.type).toBe('template');
  });
});
