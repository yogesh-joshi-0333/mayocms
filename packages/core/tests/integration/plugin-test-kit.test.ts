import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { createPluginHarness, createTestSite, zipPluginFolder, type TestSite } from '../../src/server/testing.js';

// R3: the plugin test kit (`mayocms/testing`) runs a plugin against a throw-away site.

const CODE = `module.exports = { register(ctx) {
  ctx.shortcodes.add('hello', ({ attrs }) => '<p>Hello ' + attrs.name + '</p>');
} };`;

function writePlugin(root: string, slug: string, permissions: string[]): string {
  const dir = join(root, slug);
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions }));
  writeFileSync(join(dir, 'index.cjs'), CODE);
  writeFileSync(join(dir, 'lib', 'util.cjs'), 'module.exports = 1;');
  writeFileSync(join(dir, '.env'), 'SECRET=1');
  mkdirSync(join(dir, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'x', 'index.js'), '');
  return dir;
}

describe('plugin test kit', () => {
  let root: string;
  let site: TestSite;
  const prev = process.env.MAYO_SITE_DIR;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'mayo-ptk-'));
    site = await createTestSite();
  });

  afterAll(async () => {
    rmSync(root, { recursive: true, force: true });
  });

  it('zips a plugin folder without dot files and node_modules', () => {
    const dir = writePlugin(root, 'zipme', ['shortcodes']);
    const names = new AdmZip(zipPluginFolder(dir, 'zipme')).getEntries().map((e) => e.entryName).sort();
    expect(names).toEqual(['zipme/index.cjs', 'zipme/lib/util.cjs', 'zipme/plugin.json']);
  });

  it('installs and activates a plugin folder, then serves its shortcode', async () => {
    const dir = writePlugin(root, 'hello-kit', ['shortcodes']);
    expect(await site.installPlugin(dir)).toEqual({ slug: 'hello-kit' });
    const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const created = await site.request('POST', '/api/v1/content/post', { title: 'Hi', slug: 'hi', status: 'published', contentBlocks: [para('[hello name="Ada"]')] });
    expect(created.status).toBe(201);
    expect(await (await site.get('/wp-json/wp/v2/posts?slug=hi')).text()).toContain('Hello Ada');
  });

  it('throws with the server message when activation is refused', async () => {
    const dir = writePlugin(root, 'no-perm-kit', ['shortcodes']);
    await expect(site.installPlugin(dir, { permissions: [] })).rejects.toThrow(/activate of no-perm-kit failed: 4\d\d/);
  });

  it('close() deletes the site folder and restores env vars', async () => {
    const dir = site.siteDir;
    expect(existsSync(dir)).toBe(true);
    await site.close();
    expect(existsSync(dir)).toBe(false);
    expect(process.env.MAYO_SITE_DIR).toBe(prev);
  });

  it('#136 createPluginHarness installs in one call and cleans up when permission is denied', async () => {
    const dir = writePlugin(root, 'harness-kit', ['shortcodes']);
    writeFileSync(join(dir, 'index.cjs'), CODE.replaceAll('hello', 'harnesshello'));
    const harness = await createPluginHarness(dir);
    try {
      expect(harness.slug).toBe('harness-kit');
      expect((await harness.get('/api/v1/health')).status).toBeLessThan(500);
    } finally {
      await harness.close();
    }
    expect(process.env.MAYO_SITE_DIR).toBe(prev);
    // Permission-denied example: activation refused, no server or folder left behind.
    const started = Date.now();
    await expect(createPluginHarness(dir, { permissions: [] })).rejects.toThrow(/activate of harness-kit failed: 4\d\d/);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(process.env.MAYO_SITE_DIR).toBe(prev);
  }, 60_000);
});
