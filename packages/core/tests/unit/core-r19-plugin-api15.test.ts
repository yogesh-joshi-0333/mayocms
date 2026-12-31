import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { closeDatabase, getDatabase, schemaFor, type MayoDB } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { checkApprovedPermissions, getApprovedPermissions } from '../../src/server/services/plugins/plugin-approvals.js';
import { ownedPluginCapabilities, removePluginCapabilities, syncPluginCapabilities } from '../../src/server/services/plugins/plugin-capabilities.js';
import { deletePluginContent, ownedPluginContent } from '../../src/server/services/plugins/plugin-content.js';
import { ownedPluginRoles, removePluginRoles } from '../../src/server/services/plugins/plugin-roles.js';
import { grantLevel, levelLockedPostIds, listLevels, postRestriction, restrictPost } from '../../src/server/services/plugins/plugin-members.js';
import { callPluginService } from '../../src/server/services/plugins/plugin-services.js';
import { parseShortcode, PluginBlocksSchema } from '../../src/server/services/plugins/shortcodes.js';
import { clearPluginNotices, noticesFor, setPluginNotice } from '../../src/server/services/plugins/plugin-notices.js';
import { missingRequirements } from '../../src/server/services/plugins/plugin-dependencies.js';
import { pluginStyleLinks, registerPluginAssets, releasePluginAssets, servePluginAsset } from '../../src/server/services/plugins/plugin-assets.js';
import { parsePluginForms, redirectTarget } from '../../src/server/services/plugins/plugin-forms.js';
import { PluginAdminSchema } from '../../src/server/services/plugins/plugin-admin-pages.js';
import {
  claimDownloadUse,
  createDownloadToken,
  hasDownloadUse,
  isValidPluginFileName,
  listPluginFiles,
  pluginFilesDir,
  putPluginFile,
  resolvePluginFile,
  verifyDownloadToken,
} from '../../src/server/services/plugins/plugin-files.js';
import { normalizePluginFetchInit, safePluginFetch } from '../../src/server/services/plugins/plugin-http.js';
import { setPluginOptionValue, setPluginStorageValue } from '../../src/server/services/plugins/plugin-data.js';
import { isValidPluginDataKey, maxActivePlugins, takeWindowToken } from '../../src/server/services/plugins/plugin-limits.js';
import { getPluginPart, plainJson } from '../../src/server/services/plugins/theme-data.js';
import { onSqlite } from '../helpers/dialect.js';

// Round 19 plugin/API15: untouched ctx/declarative surfaces. Ownership records and
// stored plugin state must never be trusted blindly, and malformed plugin input
// must fail closed instead of being coerced, truncated or adopted.

describe.skipIf(!onSqlite)('core r19 plugin/api15', () => {
  let dir: string;
  let db: MayoDB;
  const prevDbPath = process.env.DATABASE_PATH;

  const putSetting = async (key: string, value: string) => {
    const { siteSettings } = schemaFor(db);
    await db
      .insert(siteSettings)
      .values({ key, value, isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value } });
  };
  const getSetting = async (key: string) => {
    const { siteSettings } = schemaFor(db);
    const rows = await db.select().from(siteSettings).where(eq(siteSettings.key, key));
    return rows[0]?.value ?? null;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r19-'));
    await closeDatabase();
    process.env.DATABASE_PATH = join(dir, 'mayo.db');
    db = getDatabase().db;
    runMigrations(db);
    const { customPostTypes, permissions, roles, users } = schemaFor(db);
    await db
      .insert(roles)
      .values([
        { id: 'subscriber', name: 'Subscriber', isSystem: true },
        { id: 'admin', name: 'Admin', isSystem: true },
      ])
      .onConflictDoNothing();
    await db.insert(permissions).values({ id: 'posts:create', description: 'Create posts' }).onConflictDoNothing();
    await db
      .insert(customPostTypes)
      .values({ id: 'post-type-post', slug: 'post', singularName: 'Post', pluralName: 'Posts' })
      .onConflictDoNothing();
    await db.insert(users).values({
      id: 'user-1',
      username: 'member1',
      email: 'member1@c.test',
      passwordHash: 'x',
      displayName: 'Member One',
      roleId: 'subscriber',
    });
  });

  afterAll(async () => {
    clearPluginNotices('r19-notices');
    releasePluginAssets('r19-assets');
    await closeDatabase();
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a damaged approval record fails closed; only a missing record is adopted once', async () => {
    const plugin = { isBuiltin: false, manifest: { slug: 'r19-approvals', permissions: ['posts:read', 'mail:send'] } };
    await putSetting('plugin_approved_permissions:r19-approvals', 'not json');
    expect(await getApprovedPermissions(db, 'r19-approvals')).toBeNull();
    const verdict = await checkApprovedPermissions(db, plugin);
    expect(verdict.ok).toBe(false);
    expect(verdict.extra).toEqual(['posts:read', 'mail:send']);
    // The damaged record is left for the admin to re-approve, not overwritten as adopted.
    expect(await getSetting('plugin_approved_permissions:r19-approvals')).toBe('not json');

    await putSetting('plugin_approved_permissions:r19-approvals', JSON.stringify(['posts:read', 42]));
    expect((await checkApprovedPermissions(db, plugin)).ok).toBe(false);
  });

  it('ownership records cannot name core permissions, roles or post types', async () => {
    await putSetting('plugin_capabilities:r19-own', JSON.stringify(['posts:create', 'r19-own:manage', 'other:manage', 'r19-own:manage', 7]));
    expect(await ownedPluginCapabilities(db, 'r19-own')).toEqual(['r19-own:manage']);
    await syncPluginCapabilities(db, 'r19-own', [{ name: 'manage', description: 'Manage', roles: [] }]);
    expect(await removePluginCapabilities(db, 'r19-own')).toEqual(['r19-own:manage']);
    const { permissions, roles } = schemaFor(db);
    expect((await db.select().from(permissions).where(eq(permissions.id, 'posts:create'))).length).toBe(1);

    await putSetting('plugin_roles:r19-own', JSON.stringify(['admin', 'subscriber', 'r19-own-student', 'other-student']));
    expect(await ownedPluginRoles(db, 'r19-own')).toEqual(['r19-own-student']);
    expect(await removePluginRoles(db, 'r19-own')).toEqual(['r19-own-student']);
    expect((await db.select().from(roles).where(eq(roles.id, 'admin'))).length).toBe(1);

    await putSetting(
      'plugin_content:r19-own',
      JSON.stringify({ postTypes: ['post', 'page', 'r19-things', 'r19-things', 9], taxonomies: ['category', 'r19-tags'] })
    );
    expect(await ownedPluginContent(db, 'r19-own')).toEqual({ postTypes: ['r19-things'], taxonomies: ['r19-tags'] });
    await deletePluginContent(db, 'r19-own');
    const { customPostTypes } = schemaFor(db);
    expect((await db.select().from(customPostTypes).where(eq(customPostTypes.slug, 'post'))).length).toBe(1);
  });

  it('members: strict input, damaged stored levels ignored, damaged restriction locks', async () => {
    await expect(grantLevel('club', 'user-1', 'gold', { expiresAt: 'Jan 1 2099' })).rejects.toThrow(/ISO/);
    await expect(grantLevel('club', 'user-1', 'gold', { expiresAt: '2099-02-30T00:00:00Z' })).rejects.toThrow(/ISO/);
    await expect(grantLevel('club', 'user-1', 'gold', { expires: '2099-01-01T00:00:00Z' })).rejects.toThrow(/unknown/i);
    await expect(grantLevel('club', 123, 'gold')).rejects.toThrow(/userId/);
    await expect(grantLevel('club', 'user-1', 'gold', [])).rejects.toThrow(/options/);
    expect((await grantLevel('club', 'user-1', 'gold', { expiresAt: '2099-01-01' })).expiresAt).toBe('2099-01-01T00:00:00.000Z');

    await putSetting(
      'member_levels:user-1',
      JSON.stringify({
        gold: { plugin: 'club', grantedAt: '2026-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' },
        broken: null,
        weird: { plugin: 42, grantedAt: 'x', expiresAt: 'not-a-date' },
      })
    );
    expect((await listLevels('user-1')).map((l) => l.level)).toEqual(['gold']);

    const { posts } = schemaFor(db);
    await db.insert(posts).values({
      id: 'post-1',
      postTypeSlug: 'post',
      title: 'Members only',
      slug: 'members-only-r19',
      contentBlocks: '[]',
      authorId: 'user-1',
      status: 'published',
      visibility: 'members',
    });
    await putSetting('member_restrict:post-1', 'damaged');
    expect(await postRestriction('post-1')).toEqual({ plugin: '', levels: [] });
    expect(await levelLockedPostIds(['post-1'], { id: 'user-1', roleId: 'subscriber', permissions: [] })).toEqual(new Set(['post-1']));
    await expect(restrictPost('other', 'post-1', [])).rejects.toThrow(/restricted/);
    await expect(restrictPost('club', 'post-1', 'gold')).rejects.toThrow(/array/);
  });

  it('services, shortcodes, notices and dependencies refuse malformed references', async () => {
    await expect(callPluginService('caller', 'shop/orders/extra', {})).rejects.toThrow(/services\.call/);
    await expect(callPluginService('caller', 'Shop/orders', {})).rejects.toThrow(/services\.call/);
    await expect(callPluginService('caller', 'shop/orders', [])).rejects.toThrow(/object/);
    // Owner off: still null, as documented.
    expect(await callPluginService('caller', 'shop/orders', {})).toBeNull();

    const sc = parseShortcode('[pricing __proto__="x" constructor="y" plan="pro"]');
    expect(sc?.attrs.plan).toBe('pro');
    expect(Object.prototype.hasOwnProperty.call(sc?.attrs, '__proto__')).toBe(true);
    expect(sc?.attrs['__proto__']).toBe('x');
    expect(
      PluginBlocksSchema.safeParse([
        {
          name: 'box',
          label: 'Box',
          shortcode: 'pricing',
          fields: [
            { key: 'plan', label: 'Plan', type: 'select', options: ['a', 'a'], default: 'missing' },
            { key: 'plan', label: 'Again' },
          ],
        },
      ]).success
    ).toBe(false);

    expect(() => setPluginNotice('r19-notices', 'setup', { text: 'Hi', tone: 'info', extra: true })).toThrow(/Invalid notice/);
    expect(() => setPluginNotice('r19-notices', 'setup', { text: 'Hi\u0007there' })).toThrow(/Invalid notice/);
    const notice = setPluginNotice('r19-notices', 'setup', { text: 'Hello', capability: 'Settings:Manage' });
    notice.text = 'mutated';
    expect(noticesFor({ roleId: 'admin', permissions: ['settings:manage'] })[0]?.text).toBe('Hello');

    const self = { manifest: { slug: 'selfish', name: 'Selfish', version: '1.0.0', requires: [{ slug: 'selfish' }, { slug: 'selfish' }] } } as never;
    expect(missingRequirements(self, [{ ...(self as object), isActive: false } as never])).toMatch(/itself/);
  });

  it('assets, plugin forms and admin pages: duplicates and unsafe paths refused', () => {
    const pluginDir = join(dir, 'plugin-assets');
    mkdirSync(join(pluginDir, 'assets'), { recursive: true });
    writeFileSync(join(pluginDir, 'assets', 'ok.css'), 'a{}');
    writeFileSync(join(dir, 'outside.css'), 'b{}');
    symlinkSync(join(dir, 'outside.css'), join(pluginDir, 'assets', 'evil.css'));
    registerPluginAssets('r19-assets', pluginDir, { styles: ['assets/ok.css', 'assets/ok.css', 'assets/evil.css', 'assets/missing.css'] });
    expect(pluginStyleLinks()).toBe('<link rel="stylesheet" href="/plugin-assets/r19-assets/ok.css">');

    let status = 0;
    const res = {
      status(code: number) {
        status = code;
        return this;
      },
      end() {
        return this;
      },
      setHeader() {},
      sendFile() {},
    };
    expect(() => servePluginAsset({ path: '/plugin-assets/r19-assets/a.css%00.png' } as never, res as never)).not.toThrow();
    expect(status).toBe(404);

    expect(
      parsePluginForms([
        { action: '/buy', fields: [{ name: 'plan', type: 'select', options: [] }] },
        { action: '/buy', fields: [{ name: 'a' }, { name: 'a' }] },
        { action: '/buy', fields: [{ name: 'plan', type: 'select', options: ['a', 'a'] }] },
        { action: '/buy', fields: [{ name: 'email', type: 'email' }] },
      ])
    ).toHaveLength(1);
    expect(redirectTarget('https://user@checkout.stripe.com/pay', '')).toBeNull();
    expect(redirectTarget('/thanks', '')).toEqual({ kind: 'local', url: '/thanks' });

    const page = { title: 'Page', components: [{ type: 'markdown', text: 'hi' }] };
    expect(
      PluginAdminSchema.safeParse({
        menu: [
          { id: 'main', label: 'Main', page: 'home' },
          { id: 'main', label: 'Again', page: 'home' },
        ],
        pages: { home: page },
      }).success
    ).toBe(false);
    expect(
      PluginAdminSchema.safeParse({
        menu: [{ id: 'main', label: 'Main', page: 'home' }],
        pages: {
          home: {
            title: 'Page',
            components: [
              {
                type: 'form',
                fields: [
                  { key: 'a', label: 'A', type: 'text' },
                  { key: 'a', label: 'Again', type: 'text' },
                ],
                submit: { path: 'rest:/save' },
              },
            ],
          },
        },
      }).success
    ).toBe(false);
  });

  it('private files: Windows names, strict base64, symlinks and download counters', async () => {
    for (const bad of ['CON.txt', 'nul', 'file.', 'COM1.pdf']) expect(isValidPluginFileName(bad), bad).toBe(false);
    expect(() => putPluginFile('r19-files', 'x.bin', 'A', dir)).toThrow(/base64/);
    expect(() => putPluginFile('r19-files', 'x.bin', 'AB=C', dir)).toThrow(/base64/);
    expect(putPluginFile('r19-files', 'book.pdf', Buffer.from('PDF').toString('base64'), dir).size).toBe(3);

    const filesDir = pluginFilesDir('r19-files', dir);
    writeFileSync(join(dir, 'secret.txt'), 'secret');
    symlinkSync(join(dir, 'secret.txt'), join(filesDir, 'link.txt'));
    mkdirSync(join(filesDir, 'folder.txt'));
    expect(listPluginFiles('r19-files', dir)).toEqual([{ name: 'book.pdf', size: 3 }]);
    expect(resolvePluginFile('r19-files', 'link.txt', dir)).toBeNull();
    expect(() => putPluginFile('r19-files', 'link.txt', Buffer.from('x').toString('base64'), dir)).toThrow(/link|symbolic/i);
    expect(existsSync(join(dir, 'secret.txt'))).toBe(true);

    const { token } = await createDownloadToken(db, 'r19-files', 'book.pdf', { maxUses: 1 });
    const grant = await verifyDownloadToken(db, token);
    expect(grant).not.toBeNull();
    await putSetting(`download_uses:${grant!.tokenId}`, JSON.stringify({ u: -5, e: grant!.expiresAt }));
    expect(await hasDownloadUse(db, grant!)).toBe(false);
    expect(await claimDownloadUse(db, grant!)).toBe(false);

    // A weak stored signing key is replaced, so a known/guessed value cannot forge links.
    await putSetting('download_secret', 'x');
    const fresh = await createDownloadToken(db, 'r19-files', 'book.pdf', {});
    expect((await getSetting('download_secret'))!.length).toBeGreaterThanOrEqual(32);
    expect(await verifyDownloadToken(db, fresh.token)).not.toBeNull();
  });

  it('http fetch, storage/options, limits and theme data refuse silent coercion', async () => {
    expect(() => normalizePluginFetchInit({ method: 'POST', headers: { 'X-A': '1', 'x-a': '2' } })).toThrow(/twice|duplicate/i);
    expect(() => normalizePluginFetchInit({ method: 'POST', body: 'x', redirect: 'follow' })).toThrow(/unknown/i);
    expect(() => normalizePluginFetchInit({ method: 42 })).toThrow(/method/i);
    await expect(safePluginFetch('https://user:pass@api.example.com/x', () => {})).rejects.toThrow(/user|password|credentials/i);

    await expect(setPluginStorageValue(db, 'r19-data', 'k', () => 1)).rejects.toThrow(/JSON/);
    await expect(setPluginStorageValue(db, 'r19-data', 'k', { n: Number.NaN })).rejects.toThrow(/JSON/);
    await expect(setPluginOptionValue(db, 'r19-data', 'k', { nested: true })).rejects.toThrow(/text|string/i);
    expect(await setPluginOptionValue(db, 'r19-data', 'count', 42)).toBe(true);

    expect(isValidPluginDataKey('a\u0085b')).toBe(false);
    expect(maxActivePlugins({ MAYO_MAX_ACTIVE_PLUGINS: '7abc' })).toBe(20);
    expect(maxActivePlugins({ MAYO_MAX_ACTIVE_PLUGINS: '999999' })).toBe(20);
    expect(takeWindowToken('r19-zero', 'plug', 0, 60_000, 1000)).toBe(false);

    expect(plainJson({ n: Number.POSITIVE_INFINITY }, 1024)).toBeUndefined();
    expect(await getPluginPart('shop', 'grid', { q: 'x'.repeat(5000) })).toBe('');
  });
});
