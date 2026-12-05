import { describe, it, expect } from 'vitest';
import { PluginAdminSchema, visiblePluginAdmin } from '../../src/server/services/plugins/plugin-admin-pages.js';
import { buildTableUrl, normalizeTableResponse } from '../../src/admin/views/PluginPageView.js';

const admin = {
  menu: [
    {
      id: 'shop',
      label: 'Shop',
      icon: 'shopping-bag',
      position: 30,
      capability: 'settings:manage',
      children: [
        { id: 'orders', label: 'Orders', page: 'orders' },
        { id: 'mine', label: 'My orders', page: 'mine', capability: 'user' },
      ],
    },
  ],
  pages: {
    orders: {
      title: 'Orders',
      components: [
        { type: 'stats', source: 'rest:/stats' },
        { type: 'table', source: 'rest:/orders', columns: ['number', { key: 'total', label: 'Total' }], rowActions: [{ label: 'Refund', method: 'post', path: 'rest:/orders/:id/refund', confirm: 'Refund?' }] },
      ],
    },
    mine: { title: 'My orders', capability: 'user', components: [{ type: 'markdown', text: '# Hi' }] },
  },
};

describe('plugin admin pages manifest', () => {
  it('accepts a valid menu with pages and fills defaults', () => {
    const parsed = PluginAdminSchema.parse(admin);
    expect(parsed.menu[0]!.children).toHaveLength(2);
    const table = parsed.pages.orders!.components[1]!;
    expect(table.type === 'table' && table.rowKey).toBe('id');
  });

  it('rejects data sources outside the plugin API, dot segments and unknown pages', () => {
    const bad = (source: string) =>
      PluginAdminSchema.safeParse({ menu: [{ id: 'm', label: 'M', page: 'p' }], pages: { p: { title: 'P', components: [{ type: 'stats', source }] } } }).success;
    expect(bad('rest:/ok/path')).toBe(true);
    for (const s of ['/api/v1/users', 'https://evil.test/x', 'rest://evil.test', 'rest:/../users', 'rest:/a/../../users', 'rest:/a?x=1', 'rest:/a\\b', 'rest:/a//b', 'javascript:alert(1)']) {
      expect(bad(s), s).toBe(false);
    }
    expect(PluginAdminSchema.safeParse({ menu: [{ id: 'm', label: 'M', page: 'nope' }], pages: {} }).success).toBe(false);
    expect(PluginAdminSchema.safeParse({ menu: [{ id: 'm', label: 'M', page: 'p', capability: '*' }], pages: { p: { title: 'P', components: [{ type: 'markdown', text: 'x' }] } } }).success).toBe(false);
  });

  it('shows each viewer only the menu entries and pages they may open', () => {
    const parsed = PluginAdminSchema.parse(admin);
    const plugins = [{ slug: 'shop', admin: parsed }];
    const author = visiblePluginAdmin(plugins, { roleId: 'author', permissions: ['posts:create'] });
    expect(author.menus[0]!.items.map((i) => i.path)).toEqual(['/admin/p/shop/mine']);
    expect(Object.keys(author.pages)).toEqual(['shop/mine']);
    const manager = visiblePluginAdmin(plugins, { roleId: 'admin', permissions: ['settings:manage'] });
    expect(Object.keys(manager.pages).sort()).toEqual(['shop/mine', 'shop/orders']);
    const root = visiblePluginAdmin(plugins, { roleId: 'super-admin', permissions: [] });
    expect(Object.keys(root.pages)).toHaveLength(2);
  });

  it('a model menu entry links to the records screen of the plugin model', () => {
    const parsed = PluginAdminSchema.parse({ menu: [{ id: 'm', label: 'Desk', children: [{ id: 't', label: 'Tickets', model: 'ticket' }] }], pages: {} });
    const out = visiblePluginAdmin([{ slug: 'help-desk', admin: parsed }], { roleId: 'admin', permissions: ['settings:manage'] });
    expect(out.menus[0]!.items).toEqual([{ id: 't', label: 'Tickets', path: '/admin/data/help_desk_ticket' }]);
    expect(PluginAdminSchema.safeParse({ menu: [{ id: 'm', label: 'M', children: [{ id: 't', label: 'T', model: 'x', page: 'p' }] }], pages: {} }).success).toBe(false);
  });

  it('a page capability stricter than its menu entry still hides it', () => {
    const parsed = PluginAdminSchema.parse({
      menu: [{ id: 'm', label: 'M', capability: 'user', page: 'secret' }],
      pages: { secret: { title: 'S', capability: 'users:manage', components: [{ type: 'markdown', text: 'x' }] } },
    });
    const out = visiblePluginAdmin([{ slug: 'x', admin: parsed }], { roleId: 'subscriber', permissions: [] });
    expect(out.menus).toEqual([]);
    expect(out.pages).toEqual({});
  });

  it('accepts valid chart, detail, and tabs components with defaults', () => {
    const parsed = PluginAdminSchema.parse({
      menu: [{ id: 'm', label: 'Analytics', page: 'overview' }],
      pages: {
        overview: {
          title: 'Overview',
          components: [
            { type: 'chart', title: 'Visits', source: 'rest:/visits', kind: 'bar' },
            { type: 'chart', source: 'rest:/revenue', kind: 'line', labelKey: 'day', valueKey: 'amount' },
            {
              type: 'detail',
              title: 'Profile',
              source: 'rest:/profile',
              fields: [{ key: 'name', label: 'Name' }],
              actions: [{ label: 'Sync', method: 'post', path: 'rest:/profile/sync', confirm: 'Sync now?' }],
            },
            {
              type: 'tabs',
              tabs: [
                { id: 'a', label: 'Summary', components: [{ type: 'markdown', text: 'Hello' }] },
                { id: 'b', label: 'Metrics', components: [{ type: 'chart', source: 'rest:/visits', kind: 'line' }] },
              ],
            },
          ],
        },
      },
    });
    const comps = parsed.pages.overview!.components;
    const chart0 = comps[0]!;
    expect(chart0.type === 'chart' && chart0.labelKey).toBe('label');
    expect(chart0.type === 'chart' && chart0.valueKey).toBe('value');
    const detail = comps[2]!;
    expect(detail.type === 'detail' && detail.actions).toHaveLength(1);
    const tabs = comps[3]!;
    expect(tabs.type === 'tabs' && tabs.tabs).toHaveLength(2);
  });

  it('rejects nested tabs, more than 6 tabs, and bad source on chart/detail', () => {
    const wrap = (component: unknown) =>
      PluginAdminSchema.safeParse({
        menu: [{ id: 'm', label: 'M', page: 'p' }],
        pages: { p: { title: 'P', components: [component] } },
      }).success;

    // Nested tabs rejected
    expect(
      wrap({
        type: 'tabs',
        tabs: [
          {
            id: 'outer',
            label: 'Outer',
            components: [{ type: 'tabs', tabs: [{ id: 'inner', label: 'Inner', components: [{ type: 'markdown', text: 'x' }] }] }],
          },
        ],
      })
    ).toBe(false);

    // More than 6 tabs rejected
    expect(
      wrap({
        type: 'tabs',
        tabs: Array.from({ length: 7 }, (_, i) => ({
          id: `t${i}`,
          label: `Tab ${i}`,
          components: [{ type: 'markdown', text: 'x' }],
        })),
      })
    ).toBe(false);

    // Bad source rejected for chart and detail
    for (const badSource of ['https://evil.test/data', '/api/v1/posts', 'rest:/../secret', 'rest:/a?x=1']) {
      expect(wrap({ type: 'chart', source: badSource, kind: 'bar' }), `chart ${badSource}`).toBe(false);
      expect(wrap({ type: 'detail', source: badSource }), `detail ${badSource}`).toBe(false);
    }
  });

  it('accepts table search and pageSize within bounds and rejects out-of-range pageSize', () => {
    const wrap = (extra: Record<string, unknown>) =>
      PluginAdminSchema.safeParse({
        menu: [{ id: 'm', label: 'M', page: 'p' }],
        pages: { p: { title: 'P', components: [{ type: 'table', source: 'rest:/orders', columns: ['id'], ...extra }] } },
      }).success;
    expect(wrap({ search: true, pageSize: 25 })).toBe(true);
    expect(wrap({ pageSize: 100 })).toBe(true);
    expect(wrap({ pageSize: 0 })).toBe(false);
    expect(wrap({ pageSize: 101 })).toBe(false);
  });

  it('builds table URLs with only set query parameters', () => {
    expect(buildTableUrl('shop', 'rest:/orders')).toBe('/api/v1/shop/orders');
    expect(buildTableUrl('shop', 'rest:/orders', { page: 2, limit: 20 })).toBe('/api/v1/shop/orders?page=2&limit=20');
    expect(buildTableUrl('shop', 'rest:/orders', { page: 1, limit: 20, search: '  alice smith  ' })).toBe(
      '/api/v1/shop/orders?page=1&limit=20&search=alice+smith'
    );
    expect(buildTableUrl('shop', 'rest:/orders', { page: 1, search: '   ' })).toBe('/api/v1/shop/orders?page=1');
  });

  it('normalizes table responses from plain arrays or { items, total } objects', () => {
    expect(normalizeTableResponse([{ id: 1 }, { id: 2 }])).toEqual({ items: [{ id: 1 }, { id: 2 }], total: null });
    expect(normalizeTableResponse({ items: [{ id: 1 }], total: 42 })).toEqual({ items: [{ id: 1 }], total: 42 });
    expect(normalizeTableResponse({ items: [{ id: 1 }] })).toEqual({ items: [{ id: 1 }], total: null });
    expect(normalizeTableResponse(null)).toEqual({ items: [], total: null });
  });
});
