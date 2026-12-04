import { describe, it, expect } from 'vitest';
import { PluginAdminSchema, visiblePluginAdmin } from '../../src/server/services/plugins/plugin-admin-pages.js';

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
});
