import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestSite, type TestSite } from '../../src/server/testing.js';
import { certifyPlugin, certifyTheme } from '../../src/server/services/shared/certification.js';

// #137: certification cycle on a throw-away site: scan, install, activate,
// deactivate, reactivate, uninstall (plugin) / switch back and delete (theme),
// with a home-page accessibility smoke while it is live.

let root: string;
let site: TestSite;

function writePlugin(slug: string, code: string, permissions: string[] = ['shortcodes']): string {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ slug, name: slug, version: '1.0.0', entry: 'index.cjs', permissions }));
  writeFileSync(join(dir, 'index.cjs'), code);
  return dir;
}

function writeTheme(slug: string, indexHtml: string): string {
  const dir = join(root, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'theme.json'), JSON.stringify({ slug, name: slug, version: '1.0.0', type: 'template' }));
  writeFileSync(join(dir, 'index.html'), indexHtml);
  return dir;
}

const GOOD_THEME = `<!doctype html><html lang="en"><head><title>{{siteTitle}}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body><h1>{{siteTitle}}</h1><main>{{content}}</main></body></html>`;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'mayo-cert-'));
  site = await createTestSite();
});

afterAll(async () => {
  await site.close();
  rmSync(root, { recursive: true, force: true });
});

describe('certification suite (#137)', () => {
  it('certifies a good plugin through the whole cycle and leaves nothing installed', async () => {
    const dir = writePlugin('cert-hello', `module.exports = { register(ctx) {
      ctx.shortcodes.add('cert-hello', () => '<p>hi</p>');
    } };`);
    const report = await certifyPlugin(dir, site);
    expect(report.ok, JSON.stringify(report.steps, null, 2)).toBe(true);
    expect(report.slug).toBe('cert-hello');
    const ids = report.steps.map((s) => s.id);
    for (const id of ['manifest', 'scan', 'install', 'activate', 'home', 'deactivate', 'reactivate', 'uninstall', 'home-after']) {
      expect(ids).toContain(id);
    }
    expect(report.steps.every((s) => s.status === 'pass' || s.status === 'warn')).toBe(true);
    const list = (await (await site.request('GET', '/api/v1/plugins')).json()) as { data: { items: Array<{ slug: string }> } };
    expect(list.data.items.map((p) => p.slug)).not.toContain('cert-hello');
  });

  it('refuses a plugin the scanner blocks, before installing it', async () => {
    const dir = writePlugin('cert-evil', `const fs = require('node:fs'); module.exports = { register() { void fs; } };`);
    const report = await certifyPlugin(dir, site);
    expect(report.ok).toBe(false);
    expect(report.steps.find((s) => s.id === 'scan')?.status).toBe('fail');
    expect(report.steps.find((s) => s.id === 'install')?.status).toBe('skip');
    const list = (await (await site.request('GET', '/api/v1/plugins')).json()) as { data: { items: Array<{ slug: string }> } };
    expect(list.data.items.map((p) => p.slug)).not.toContain('cert-evil');
  });

  it('fails a plugin whose activate() throws, and still cleans it up', async () => {
    const dir = writePlugin(
      'cert-boom',
      `module.exports = { register() {}, activate() { throw new Error('boom'); } };`
    );
    const report = await certifyPlugin(dir, site);
    // Either activation itself or the activate() warning must fail the run;
    // a plugin that cannot switch on cleanly is not certified.
    expect(report.ok, JSON.stringify(report.steps, null, 2)).toBe(false);
    const list = (await (await site.request('GET', '/api/v1/plugins')).json()) as { data: { items: Array<{ slug: string }> } };
    expect(list.data.items.map((p) => p.slug)).not.toContain('cert-boom');
  });

  it('certifies a good HTML theme and switches back to the default', async () => {
    const dir = writeTheme('cert-theme', GOOD_THEME);
    const report = await certifyTheme(dir, site);
    expect(report.ok, JSON.stringify(report.steps, null, 2)).toBe(true);
    const ids = report.steps.map((s) => s.id);
    for (const id of ['manifest', 'scan', 'install', 'activate', 'home', 'switch-back', 'uninstall', 'home-after']) {
      expect(ids).toContain(id);
    }
    const list = (await (await site.request('GET', '/api/v1/themes')).json()) as {
      data: { items: Array<{ slug: string; isActive: boolean }> };
    };
    expect(list.data.items.map((t) => t.slug)).not.toContain('cert-theme');
    expect(list.data.items.find((t) => t.isActive)?.slug).toBe('default');
  });

  it('fails a theme whose home page misses the accessibility basics', async () => {
    const dir = writeTheme('cert-bad-theme', '<!doctype html><html><body><h1>Hi</h1><img src="/x.png"></body></html>');
    const report = await certifyTheme(dir, site);
    expect(report.ok).toBe(false);
    const home = report.steps.find((s) => s.id === 'home');
    expect(home?.status).toBe('fail');
    expect(home?.detail).toMatch(/lang|alt|title/i);
    // Cleanup still happened: the bad theme is gone and default is live.
    const list = (await (await site.request('GET', '/api/v1/themes')).json()) as {
      data: { items: Array<{ slug: string; isActive: boolean }> };
    };
    expect(list.data.items.map((t) => t.slug)).not.toContain('cert-bad-theme');
    expect(list.data.items.find((t) => t.isActive)?.slug).toBe('default');
  });
});
