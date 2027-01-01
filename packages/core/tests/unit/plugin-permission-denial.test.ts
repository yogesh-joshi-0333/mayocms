import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activatePluginInWorkerSandbox } from '../../src/server/services/shared/security-scanner.js';
import { isValidPluginPermission, permissionSetsMatch } from '../../src/server/services/plugins/plugin-permissions.js';
import { releaseVisitor, usesVisitor } from '../../src/server/services/plugins/plugin-visitor.js';

/**
 * Permission denial: a refused registration must leave nothing behind, and
 * the manifest catalogue must refuse wildcard/secret permissions outright.
 */
const noHooks = { on: () => undefined } as never;
const dirs: string[] = [];

async function start(slug: string, code: string, grantedPermissions: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'mayo-perm-denial-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'index.cjs'), code);
  return activatePluginInWorkerSandbox(join(dir, 'index.cjs'), slug, noHooks, noHooks, () => undefined, {
    pluginDir: dir,
    grantedPermissions,
  });
}

afterAll(() => {
  for (const slug of ['denied-page', 'denied-router']) releaseVisitor(slug);
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('plugin permission denial leaves no side effects', () => {
  it('a page registration refused for missing site:pages does not grant visitor recognition', async () => {
    const code = `module.exports = { register(ctx) {
      ctx.site.page('/denied-cart', () => ({ title: 'x', html: '<p>x</p>' }));
    } };`;
    await expect(start('denied-page', code, ['site:session'])).rejects.toThrow(/lacks permission "site:pages"/);
    expect(usesVisitor('denied-page')).toBe(false);
  }, 30_000);

  it('a router mount refused for a write route without auth does not grant visitor recognition', async () => {
    const code = `module.exports = { register(ctx) {
      const r = ctx.createRouter();
      r.post('/submit', (_req, res) => res.json({ ok: true }));
      ctx.mountApiRouter('/denied-router', r);
    } };`;
    await expect(start('denied-router', code, ['rest:register', 'site:session'])).rejects.toThrow(/write routes need an explicit auth/);
    expect(usesVisitor('denied-router')).toBe(false);
  }, 30_000);
});

describe('manifest permission catalogue denial', () => {
  it.each([
    'hooks:*',
    'hooks:',
    'hooks:Save_Post',
    'hooks:other-plugin/',
    'http:fetch:*',
    'http:fetch:*.example.com',
    'http:fetch:example.com/path',
    'http:fetch:exam ple.com',
    'options:read:preview_secret',
    'options:read:PREVIEW_SECRET',
    'options:read:plugin_shop_secret_key',
    'options:read:storage_shop_cart',
    'options:read:theme_build_state',
    'options:read:',
    'services:*',
    'services:shop',
    'posts:delete',
    'POSTS:READ',
    'admin:all',
    '*',
    '',
  ])('refuses %j', (perm) => {
    expect(isValidPluginPermission(perm)).toBe(false);
  });

  it.each([
    'posts:read',
    'hooks:save_post',
    'hooks:shop/order_paid',
    'http:fetch:api.example.com',
    'http:fetch:api.example.com:8443',
    'options:read:site_title',
    'services:shop/orders',
  ])('accepts %j', (perm) => {
    expect(isValidPluginPermission(perm)).toBe(true);
  });

  it('granted permissions must match the declared set exactly (no silent extra)', () => {
    expect(permissionSetsMatch(['posts:read'], ['posts:read'])).toBe(true);
    expect(permissionSetsMatch(['posts:read', 'posts:write'], ['posts:read'])).toBe(false);
    expect(permissionSetsMatch([], ['posts:read'])).toBe(false);
    expect(permissionSetsMatch(['posts:read', 'posts:read'], ['posts:read'])).toBe(true);
  });
});
