import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginHarness } from '../../src/server/testing.js';
import { checkPluginPackage, missingGlobals } from '../../src/server/services/plugins/package-check.js';
import { PluginAdminSchema } from '../../src/server/services/plugins/plugin-admin-pages.js';
import { savedText } from '../../src/admin/views/PluginPageView.js';

const CODE = `module.exports = { register(ctx) {
  const r = ctx.createRouter();
  r.get('/feed', (req, res) => res.file('feed.xml', '<a>\u0a97</a>'));
  r.get('/list', (req, res) => res.file('list.csv', 'a,b'), { auth: 'user' });
  r.get('/page', (req, res) => res.file('page.html', '<script>1</script>'));
  r.get('/header', (req, res) => res.file('a"; x=".csv', 'a'));
  r.get('/globals', (req, res) => res.json({ url: typeof URL, buffer: typeof Buffer, fromUrl: typeof require('node:url').URL }));
  ctx.mountApiRouter('/', r);
} };`;

describe('plugin routes answer with a file', () => {
  let dir: string;
  let site: Awaited<ReturnType<typeof createPluginHarness>>;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-file-'));
    writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ slug: 'file-kit', name: 'File kit', version: '1.0.0', entry: 'index.cjs', permissions: ['rest:register'] }));
    writeFileSync(join(dir, 'index.cjs'), CODE);
    site = await createPluginHarness(dir);
  }, 120_000);
  afterAll(async () => {
    await site.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends the text with a fixed type, as a download that cannot run', async () => {
    const res = await site.get('/api/v1/file-kit/feed');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="feed.xml"');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe('<a>\u0a97</a>');
  });

  it('refuses other types and unsafe names, and keeps the auth of the route', async () => {
    expect((await site.get('/api/v1/file-kit/page')).status).toBe(500);
    expect((await site.get('/api/v1/file-kit/header')).status).toBe(500);
    expect((await fetch(`${site.url}/api/v1/file-kit/list`)).status).toBe(401);
  });

  it('plugin:check warns about the globals plugin code really lacks', async () => {
    expect(await (await site.get('/api/v1/file-kit/globals')).json()).toEqual({ url: 'undefined', buffer: 'undefined', fromUrl: 'function' });
    expect(missingGlobals("const u = new URL(x);\nconst b = Buffer.from('a');\nctx.http.fetch(u); // setTimeout(x)")).toEqual(['Buffer', 'URL']);
    expect(missingGlobals("const { URL } = require('node:url');\nnew URL(x);\n// Buffer.from(x)")).toEqual([]);
    writeFileSync(join(dir, 'index.cjs'), 'module.exports = { register() { new URL("https://example.com"); } };');
    expect(checkPluginPackage(dir).warnings.join()).toContain("require('node:url')");
  });

  it('admin pages take a download link, and a form shows the message of its route', () => {
    const page = (path: string) => PluginAdminSchema.safeParse({ menu: [{ id: 'm', label: 'M', page: 'p' }], pages: { p: { title: 'P', components: [{ type: 'download', label: 'Get', path }] } } }).success;
    expect(page('rest:/list')).toBe(true);
    expect(page('https://example.com/x')).toBe(false);
    expect(savedText({ message: ' Checked. ' })).toBe('Checked.');
    expect(savedText({ message: 5 })).toBe('Saved.');
    expect(savedText(null)).toBe('Saved.');
  });
});
