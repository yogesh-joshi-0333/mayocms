import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { activatePluginRuntime, installPluginFromZip } from '../../src/server/services/plugins/plugin-loader.js';
import { RESERVED_PLUGIN_SLUGS, reservedPluginSlugMessage } from '../../src/server/services/plugins/plugin-reserved.js';

const src = (p: string) => readFileSync(join(__dirname, '../../src/server', p), 'utf8');

/** Every first path segment the core serves under /api/v1, read from the route files so a new core route cannot be missed. */
function coreApiSegments(): string[] {
  const api = src('routes/api.ts');
  const app = src('app.ts');
  const found = new Set<string>();
  for (const m of api.matchAll(/router\.(?:use|get|post|put|patch|delete|all)\(\s*(\[[^\]]*\]|'[^']*')/g)) {
    for (const s of m[1].matchAll(/'\/([a-z0-9-]+)/g)) found.add(s[1]);
  }
  for (const m of app.matchAll(/'\/api\/v1\/([a-z0-9-]+)/g)) found.add(m[1]);
  return [...found].sort();
}

function pluginZip(slug: string): Buffer {
  const zip = new AdmZip();
  zip.addFile(`${slug}/plugin.json`, Buffer.from(JSON.stringify({ slug, name: 'Test', version: '1.0.0', entry: 'index.cjs' })));
  zip.addFile(`${slug}/index.cjs`, Buffer.from('module.exports = { register() {} };'));
  return zip.toBuffer();
}

describe('plugin slugs may not take a core API path', () => {
  it('reserves every core /api/v1 segment', () => {
    const segments = coreApiSegments();
    expect(segments.length).toBeGreaterThan(20);
    expect(segments).toContain('auth');
    expect(segments).toContain('jobs');
    for (const s of segments) expect(RESERVED_PLUGIN_SLUGS.has(s), `core segment "${s}" is not reserved`).toBe(true);
  });

  it('names the reserved slug and leaves other slugs alone', () => {
    expect(reservedPluginSlugMessage('users')).toContain('"users"');
    expect(reservedPluginSlugMessage('my-shop')).toBeNull();
    expect(reservedPluginSlugMessage('form-builder')).toBeNull();
  });

  it('refuses to install a plugin whose slug is a core API path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-reserved-'));
    try {
      await expect(installPluginFromZip({} as never, pluginZip('auth'), dir)).rejects.toMatchObject({ code: 'RESERVED_PLUGIN_SLUG' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to start an already-installed third-party plugin with a reserved slug', async () => {
    const plugin = { manifest: { slug: 'settings', name: 'Test', version: '1.0.0', entry: 'index.cjs' }, directory: tmpdir(), isBuiltin: false };
    const mounted: string[] = [];
    await expect(activatePluginRuntime({} as never, plugin as never, (prefix) => mounted.push(prefix))).rejects.toMatchObject({ code: 'RESERVED_PLUGIN_SLUG' });
    expect(mounted).toEqual([]);
  });
});
