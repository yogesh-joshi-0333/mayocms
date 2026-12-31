import { describe, expect, it } from 'vitest';
import {
  HIDEABLE_ADMIN_MENUS,
  isLayoutLockedRole,
  layoutChangeViolation,
  parseHiddenAdminMenus,
  parseLayoutLockedRoles,
} from '../../src/shared/white-label.js';
import { UpdateSettingsSchema } from '../../src/server/services/system/site-settings-schema.js';
import { migrateSettingsExport } from '../../src/server/services/system/settings-transfer.js';

describe('white-label hidden menus (170)', () => {
  it('parses known menu ids, drops duplicates and never hides dashboard/settings/account', () => {
    expect(parseHiddenAdminMenus('media, plugins,media')).toEqual(['media', 'plugins']);
    expect(parseHiddenAdminMenus('dashboard,settings,account')).toEqual([]);
    expect(parseHiddenAdminMenus('')).toEqual([]);
    expect(HIDEABLE_ADMIN_MENUS).not.toContain('settings');
  });
  it('settings schema refuses unknown menu ids and super-admin layout lock', () => {
    const base = { siteTitle: 'S', brandName: 'B', primaryColor: '#111111' };
    expect(UpdateSettingsSchema.safeParse({ ...base, hiddenAdminMenus: 'media,nope' }).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({ ...base, hiddenAdminMenus: 'media,plugins' }).success).toBe(true);
    expect(UpdateSettingsSchema.safeParse({ ...base, layoutLockedRoles: 'super-admin' }).success).toBe(false);
    expect(UpdateSettingsSchema.safeParse({ ...base, layoutLockedRoles: 'author, editor' }).success).toBe(true);
  });
});

describe('client layout lock (171)', () => {
  const before = [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Old' }] },
    { type: 'image', attrs: { src: '/a.jpg', alt: 'a' } },
    { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] },
  ];
  it('allows text and picture changes only', () => {
    const after = [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'New' }] },
      { type: 'image', attrs: { src: '/b.jpg', alt: 'b' } },
      { type: 'paragraph', content: [{ type: 'text', text: 'Changed' }] },
    ];
    expect(layoutChangeViolation(before, after)).toBeNull();
  });
  it('refuses added, removed, reordered or restyled blocks and design blocks', () => {
    expect(layoutChangeViolation(before, [...before, { type: 'paragraph', content: [] }])).toMatch(/layout/i);
    expect(layoutChangeViolation(before, [before[1], before[0], before[2]])).toMatch(/layout/i);
    expect(layoutChangeViolation(before, [{ ...before[0], attrs: { level: 3 } }, before[1], before[2]])).toMatch(/layout/i);
    expect(layoutChangeViolation([{ type: 'design', attrs: { layout: 'full', html: '<p>x</p>' } }],
      [{ type: 'design', attrs: { layout: 'full', html: '<p>y</p>' } }])).toMatch(/layout/i);
  });
  it('locked roles parse and super-admin is never locked', () => {
    expect(parseLayoutLockedRoles('author, editor')).toEqual(['author', 'editor']);
    expect(isLayoutLockedRole('author', 'author,editor')).toBe(true);
    expect(isLayoutLockedRole('super-admin', 'super-admin,author')).toBe(false);
    expect(isLayoutLockedRole('editor', '')).toBe(false);
  });
});

describe('plugin settings in settings export (159 leftover)', () => {
  it('accepts non-secret plugin settings and refuses secret-looking keys', () => {
    const ok = migrateSettingsExport({
      version: 1, exportedAt: '2026-12-31T00:00:00.000Z', site: {}, server: {},
      pluginSettings: { plugin_shop_currency: 'INR', plugin_shop_show_prices: 'true' },
    });
    expect(ok.pluginSettings).toEqual({ plugin_shop_currency: 'INR', plugin_shop_show_prices: 'true' });
    expect(() => migrateSettingsExport({
      version: 1, site: {}, server: {}, pluginSettings: { plugin_shop_api_key: 'x' },
    })).toThrow(/secret/i);
    expect(() => migrateSettingsExport({
      version: 1, site: {}, server: {}, pluginSettings: { not_a_plugin_key: 'x' },
    })).toThrow(/plugin/i);
  });
});

import { buildSupportBundleText } from '../../src/admin/components/SupportBundleCard.js';

describe('support bundle text (164/165)', () => {
  it('copies check names and counts only, never other API fields', () => {
    const text = buildSupportBundleText({
      generatedAt: '2026-12-31T00:00:00.000Z',
      health: { checks: [{ id: 'backups', status: 'warn', message: 'No backup yet' }] },
      hosting: { checks: [{ name: 'mail', status: 'ok', detail: 'Mail is set up' }] },
      database: { dialect: 'sqlite', version: '3', latencyMs: 2, url: 'postgres://user:pass@host/db' },
      backups: [{ fileName: 'a.zip', createdAt: '2026-12-30T00:00:00.000Z' }],
      jobs: { total: 3, byStatus: { pending: 1, dead: 2 }, oldestPendingAgeSeconds: 90 },
    });
    expect(text).toContain('[warn] backups: No backup yet');
    expect(text).toContain('dialect: sqlite');
    expect(text).toContain('kept: 1');
    expect(text).toContain('dead: 2');
    expect(text).not.toContain('pass@host');
    expect(text).not.toContain('a.zip');
  });
});
