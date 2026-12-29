import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import AdmZip from 'adm-zip';
import { runCli } from '../../src/server/cli.js';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { siteSettings } from '../../src/server/db/schema.js';
import {
  parseInstalledThemeManifest,
  THEME_MANIFEST_JSON_SCHEMA,
  ThemeManifestSchema,
  validateThemeManifest,
} from '../../src/server/services/themes/theme-manifest.js';
import {
  findServedTheme,
  getPreviousThemeManifest,
  installThemeFromZip,
  listInstalledThemes,
} from '../../src/server/services/themes/theme-service.js';

const base = { slug: 'shop-theme', name: 'Shop', version: '1.0.0' };

describe('theme manifest v2 (107/108)', () => {
  it('old manifests still parse; version must be semver', () => {
    expect(ThemeManifestSchema.safeParse(base).success).toBe(true);
    expect(ThemeManifestSchema.safeParse({ ...base, version: '1.0' }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, version: 'latest' }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, version: '2.0.0-beta.1' }).success).toBe(true);
  });

  it('keeps license and tags instead of stripping them, with caps', () => {
    const parsed = ThemeManifestSchema.parse({ ...base, license: 'MIT', tags: ['shop', 'minimal'] });
    expect(parsed.license).toBe('MIT');
    expect(parsed.tags).toEqual(['shop', 'minimal']);
    expect(ThemeManifestSchema.safeParse({ ...base, tags: Array(11).fill('x') }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, license: 'x'.repeat(61) }).success).toBe(false);
  });

  it('parent must be another theme slug', () => {
    expect(ThemeManifestSchema.parse({ ...base, parent: 'default' }).parent).toBe('default');
    expect(ThemeManifestSchema.safeParse({ ...base, parent: 'shop-theme' }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, parent: 'Bad Slug' }).success).toBe(false);
  });

  it('requires declares mayo range and plugin ranges', () => {
    const ok = { mayo: '>=0.1.0', plugins: [{ slug: 'mayo-shop', version: '>=1.0.0' }] };
    expect(ThemeManifestSchema.parse({ ...base, requires: ok }).requires).toEqual(ok);
    expect(ThemeManifestSchema.safeParse({ ...base, requires: { mayo: 'newest' } }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, requires: { plugins: [{ slug: 'x', version: 'latest' }] } }).success).toBe(false);
  });

  it('supports and screenshots are bounded and screenshots stay inside the theme', () => {
    expect(ThemeManifestSchema.parse({ ...base, supports: ['rtl', 'dark-mode'], screenshots: ['screenshot.png', 'assets/shot-2.webp'] }).screenshots)
      .toEqual(['screenshot.png', 'assets/shot-2.webp']);
    expect(ThemeManifestSchema.safeParse({ ...base, screenshots: ['../secret.png'] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, screenshots: ['https://evil.example/x.png'] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, screenshots: ['notes.txt'] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, supports: ['Bad Token'] }).success).toBe(false);
  });

  it('settings schema: typed fields, select needs options, default must fit, keys unique', () => {
    const settings = [
      { key: 'accent', label: 'Accent', type: 'color', default: '#112233' },
      { key: 'layout', label: 'Layout', type: 'select', options: ['wide', 'boxed'], default: 'wide' },
      { key: 'show_banner', label: 'Banner', type: 'boolean', default: true },
    ];
    expect(ThemeManifestSchema.parse({ ...base, settings }).settings).toEqual(settings);
    expect(ThemeManifestSchema.safeParse({ ...base, settings: [{ key: 'x', label: 'X', type: 'select' }] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, settings: [{ key: 'x', label: 'X', type: 'color', default: 'red' }] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, settings: [{ key: 'x', label: 'X', type: 'boolean', default: 'yes' }] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, settings: [settings[0], settings[0]] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, settings: [{ key: 'Bad Key', label: 'X', type: 'text' }] }).success).toBe(false);
  });

  it('regions and templates are declared once each', () => {
    const regions = [{ id: 'sidebar', label: 'Sidebar' }];
    const templates = [{ slug: 'landing', name: 'Landing', for: 'page' }];
    const parsed = ThemeManifestSchema.parse({ ...base, regions, templates });
    expect(parsed.regions).toEqual(regions);
    expect(parsed.templates).toEqual(templates);
    expect(ThemeManifestSchema.safeParse({ ...base, regions: [regions[0], regions[0]] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, templates: [templates[0], templates[0]] }).success).toBe(false);
    expect(ThemeManifestSchema.safeParse({ ...base, templates: [{ slug: 'x', name: 'X', for: 'everything' }] }).success).toBe(false);
  });

  it('unknown keys warn, known v2 keys do not; errors are readable', () => {
    const ok = validateThemeManifest({ ...base, license: 'MIT', bogus: 1 });
    expect(ok.manifest?.slug).toBe('shop-theme');
    expect(ok.errors).toEqual([]);
    expect(ok.warnings.join(' ')).toContain('bogus');
    const bad = validateThemeManifest({ ...base, version: 'soon' });
    expect(bad.manifest).toBeNull();
    expect(bad.errors.join(' ')).toContain('version');
    expect(validateThemeManifest('nope').manifest).toBeNull();
  });

  it('published JSON schema file matches the code (no drift)', () => {
    const file = JSON.parse(readFileSync(join(process.cwd(), '..', '..', 'docs', 'themes', 'theme.schema.json'), 'utf8'));
    expect(file).toEqual(THEME_MANIFEST_JSON_SCHEMA);
    expect(Object.keys(THEME_MANIFEST_JSON_SCHEMA.properties)).toEqual(
      expect.arrayContaining(['license', 'tags', 'parent', 'requires', 'supports', 'screenshots', 'settings', 'regions', 'templates']),
    );
  });
});

describe('themes:validate / themes:pack CLI (108)', () => {
  function themeDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-theme-'));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    return dir;
  }
  const manifest = JSON.stringify({ ...base, license: 'MIT' });

  it('validate passes a good theme and warns on missing 404 and external resources', async () => {
    const dir = themeDir({ 'theme.json': manifest, 'index.html': '<img src="https://cdn.example/x.png">{{content}}' });
    try {
      const out = await runCli(['themes:validate', dir]);
      expect(out).toContain('shop-theme');
      expect(out).toContain('404');
      expect(out).toContain('cdn.example');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('validate refuses an invalid manifest', async () => {
    const dir = themeDir({ 'theme.json': JSON.stringify({ ...base, version: 'soon' }), 'index.html': 'x', '404.html': 'x' });
    try {
      await expect(runCli(['themes:validate', dir])).rejects.toThrow(/version/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('themes:pack validates first and prints the sha256', async () => {
    const dir = themeDir({ 'theme.json': manifest, 'index.html': '{{content}}', '404.html': 'lost' });
    const outZip = join(dir, 'out.zip');
    try {
      const out = await runCli(['themes:pack', dir, '--out', outZip]);
      expect(out).toMatch(/sha256 [0-9a-f]{64}/);
      const bad = themeDir({ 'theme.json': JSON.stringify({ ...base, version: 'soon' }), 'index.html': 'x' });
      try {
        await expect(runCli(['themes:pack', bad, '--out', join(bad, 'o.zip')])).rejects.toThrow(/version/);
      } finally { rmSync(bad, { recursive: true, force: true }); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// A theme installed before manifest v2: every value below was accepted by the
// pre-v2 schema (version was any short string, up to 20 tags of 40 chars,
// screenshots were any short strings, license could be empty).
const legacy = {
  slug: 'legacy-theme',
  name: 'Legacy',
  version: '1.0',
  type: 'template',
  license: '',
  tags: [...Array.from({ length: 14 }, (_, i) => `tag-${i}`), 'x'.repeat(35)],
  screenshots: ['https://cdn.example/shot.png', 'my shot.svg'],
};

describe('installed themes are read leniently, installs stay strict', () => {
  it('legacy manifest parses for reading but still fails strict validation', () => {
    const parsed = parseInstalledThemeManifest(legacy);
    expect(parsed).toMatchObject({ slug: 'legacy-theme', version: '1.0', license: '' });
    expect(parsed?.tags).toHaveLength(15);
    expect(parsed?.screenshots).toEqual(legacy.screenshots);
    expect(validateThemeManifest(legacy).manifest).toBeNull();
    expect(ThemeManifestSchema.safeParse(legacy).success).toBe(false);
  });

  it('an invalid v2 declaration is dropped, not the whole theme', () => {
    const parsed = parseInstalledThemeManifest({
      ...base,
      parent: 'shop-theme',
      settings: [
        { key: 'accent', label: 'Accent', type: 'color', default: 'red' },
      ],
      supports: ['Bad Token'],
      requires: { mayo: 'newest' },
    });
    expect(parsed?.slug).toBe('shop-theme');
    expect(parsed?.parent).toBeUndefined();
    expect(parsed?.settings).toBeUndefined();
    expect(parsed?.supports).toBeUndefined();
    expect(parsed?.requires).toBeUndefined();
  });

  it('a manifest without a usable slug, name or version is still unreadable', () => {
    expect(parseInstalledThemeManifest({ ...legacy, slug: 'Bad Slug' })).toBeNull();
    expect(parseInstalledThemeManifest({ ...legacy, name: '' })).toBeNull();
    expect(parseInstalledThemeManifest({ ...legacy, version: '' })).toBeNull();
    expect(parseInstalledThemeManifest('nope')).toBeNull();
  });

  it('legacy installed theme is listed, stays active, is served, and its previous copy reads', async () => {
    const siteDir = mkdtempSync(join(tmpdir(), 'mayo-legacy-theme-'));
    const conn = createDatabase(':memory:');
    try {
      runMigrations(conn.db);
      conn.db.insert(siteSettings).values({ key: 'active_theme', value: 'legacy-theme' }).run();
      const dir = join(siteDir, 'themes', 'legacy-theme');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'theme.json'), JSON.stringify(legacy));
      writeFileSync(join(dir, 'index.html'), '<main>{{content}}</main>{{navigation}}');
      const prevDir = join(siteDir, 'themes', '.previous', 'legacy-theme');
      mkdirSync(prevDir, { recursive: true });
      writeFileSync(join(prevDir, 'theme.json'), JSON.stringify({ ...legacy, version: '0.9' }));

      const listed = (await listInstalledThemes(conn.db, siteDir)).find((t) => t.slug === 'legacy-theme');
      expect(listed).toMatchObject({ version: '1.0', isActive: true });
      expect(listed?.tags).toHaveLength(15);
      expect(findServedTheme('legacy-theme', siteDir)).toMatchObject({ version: '1.0', isActive: true });
      expect(getPreviousThemeManifest('legacy-theme', siteDir)?.version).toBe('0.9');
    } finally {
      conn.close();
      rmSync(siteDir, { recursive: true, force: true });
    }
  });

  it('installing that same legacy manifest from a ZIP is still refused', async () => {
    const siteDir = mkdtempSync(join(tmpdir(), 'mayo-legacy-install-'));
    const conn = createDatabase(':memory:');
    try {
      runMigrations(conn.db);
      const zip = new AdmZip();
      zip.addFile('legacy-theme/theme.json', Buffer.from(JSON.stringify(legacy)));
      zip.addFile('legacy-theme/index.html', Buffer.from('<main>{{content}}</main>{{navigation}}'));
      await expect(installThemeFromZip(conn.db, zip.toBuffer(), siteDir)).rejects.toMatchObject({
        code: 'INVALID_THEME_MANIFEST',
      });
    } finally {
      conn.close();
      rmSync(siteDir, { recursive: true, force: true });
    }
  });
});
