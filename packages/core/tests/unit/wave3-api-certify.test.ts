import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { certifyPluginPackage } from '../../src/server/services/plugins/plugin-certify.js';

// Wave-3 plugin/API leftovers: certification also spots permission typos in
// declared API routes and admin menus (task 137, same idea as widgets/155).
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-wave3-certify-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = {
  name: 'Cert Wave3',
  version: '1.0.0',
  description: 'A well described plugin that does one clear thing for a site.',
  author: 'Jane Dev',
  license: 'MIT',
  homepage: 'https://example.com/cert-wave3',
  mayo: '>=0.1.0',
  entry: 'index.cjs',
  permissions: ['rest:register', 'admin:page'],
  capabilities: [{ name: 'manage-things', description: 'Manage things' }],
};

function pluginDir(name: string, manifest: Record<string, unknown>): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'index.cjs'), 'module.exports = { register() {} };');
  return dir;
}

describe('plugin:certify permission typos (task 137)', () => {
  it('warns when an api route or admin menu names a permission nobody holds', () => {
    const typo = pluginDir('typo', {
      ...base,
      slug: 'cert-typo',
      api: { routes: [{ method: 'GET', path: '/things', summary: 'List things', permission: 'setting:manage' }] },
      admin: {
        menu: [{ id: 'things', label: 'Things', capability: 'post:read', children: [{ id: 'list', label: 'List', page: 'main' }] }],
        pages: { main: { title: 'Things', capability: 'cert-typo:manage-thing', components: [{ type: 'notice', text: 'Hello' }] } },
      },
    });
    const report = certifyPluginPackage(typo);
    const check = report.checks.find((c) => c.id === 'declared-permissions');
    expect(check?.status).toBe('warn');
    expect(check?.message).toContain('setting:manage');
    expect(check?.message).toContain('post:read');
    expect(check?.message).toContain('cert-typo:manage-thing');
  });

  it('stays quiet for core permissions, own capabilities, model permissions and "user"', () => {
    const known = pluginDir('known', {
      ...base,
      slug: 'cert-known',
      api: {
        routes: [
          { method: 'GET', path: '/things', summary: 'List things', permission: 'settings:manage' },
          { method: 'POST', path: '/things', summary: 'Make a thing', permission: 'cert-known:manage-things' },
          { method: 'GET', path: '/records', summary: 'Records', permission: 'model:thing:read' },
        ],
      },
      admin: {
        menu: [{ id: 'things', label: 'Things', capability: 'user', children: [{ id: 'list', label: 'List', page: 'main', capability: 'posts:read' }] }],
        pages: { main: { title: 'Things', components: [{ type: 'notice', text: 'Hello' }] } },
      },
    });
    const report = certifyPluginPackage(known);
    expect(report.checks.some((c) => c.id === 'declared-permissions' && c.status === 'warn')).toBe(false);
  });
});
