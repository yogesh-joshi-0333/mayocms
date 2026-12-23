import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { eq } from 'drizzle-orm';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { siteSettings } from '../../src/server/db/schema.js';

// A real Astro build needs minutes and lots of memory; the builder is replaced by a fake that
// records which theme folder it built and returns a fresh build id each time.
const builds: Array<{ dir: string; html: string }> = [];
let failNext = false;
vi.mock('../../src/server/services/themes/astro-theme-builder.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/server/services/themes/astro-theme-builder.js')>();
  return {
    ...real,
    buildAstroTheme: vi.fn(async (dir: string) => {
      if (failNext) {
        failNext = false;
        throw new real.ThemeBuildError('THEME_BUILD_FAILED', 'Theme build failed.', 422, 'boom: syntax error');
      }
      builds.push({ dir, html: readFileSync(join(dir, 'pages', 'index.astro'), 'utf8') });
      const buildId = `build-${builds.length}`;
      return { buildId, dir: join(dir, buildId), entry: join(dir, buildId, 'entry.mjs'), clientDir: join(dir, buildId, 'client') };
    }),
  };
});

const { activateTheme, installThemeFromZip, listInstalledThemes } = await import(
  '../../src/server/services/themes/theme-service.js'
);

function themeZip(slug: string, heading: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ name: slug, slug, version: '1.0.0', type: 'astro' })));
  zip.addFile('pages/index.astro', Buffer.from(`<h1>${heading}</h1>\n`));
  return zip.toBuffer();
}

// Scan B11: uploading a new version of the active Astro theme replaced its files but kept serving
// the old build, so the site showed no change until someone pressed Build or switched themes.
describe('updating the active Astro theme (scan B11)', () => {
  let siteDir: string;
  let conn: DatabaseConnection;
  const setting = (key: string) =>
    conn.db.select().from(siteSettings).where(eq(siteSettings.key, key)).get()?.value ?? null;

  beforeAll(() => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-theme-update-'));
    conn = createDatabase(':memory:');
    runMigrations(conn.db);
  });

  afterAll(() => {
    conn.close();
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  beforeEach(() => {
    builds.length = 0;
    failNext = false;
  });

  it('rebuilds the active theme from the new files and serves the new build', async () => {
    await installThemeFromZip(conn.db, themeZip('live', 'Version one'), siteDir);
    await activateTheme(conn.db, 'live', siteDir);
    expect(setting('active_theme_build')).toBe('build-1');

    const updated = await installThemeFromZip(conn.db, themeZip('live', 'Version two'), siteDir);
    expect(builds).toHaveLength(2);
    expect(builds[1]!.html).toContain('Version two');
    expect(setting('active_theme_build')).toBe('build-2');
    expect(updated.isActive).toBe(true);
    expect((updated.warnings ?? []).join(' ')).not.toMatch(/did not build/);
  });

  it('keeps the old build live when the new version does not build, and says so', async () => {
    await installThemeFromZip(conn.db, themeZip('steady', 'Good'), siteDir);
    await activateTheme(conn.db, 'steady', siteDir);
    const before = setting('active_theme_build');

    failNext = true;
    const updated = await installThemeFromZip(conn.db, themeZip('steady', 'Broken'), siteDir);
    expect(setting('active_theme_build')).toBe(before);
    expect(updated.warnings?.join(' ')).toMatch(/did not build/);
    expect(setting('theme_build_error:steady')).toContain('boom');
    const listed = (await listInstalledThemes(conn.db, siteDir)).find((t) => t.slug === 'steady');
    expect(listed?.needsBuild).toBe(true);
  });

  it('does not build an Astro theme that is not active', async () => {
    await installThemeFromZip(conn.db, themeZip('idle', 'Idle'), siteDir);
    await installThemeFromZip(conn.db, themeZip('idle', 'Idle two'), siteDir);
    expect(builds).toHaveLength(0);
  });
});
