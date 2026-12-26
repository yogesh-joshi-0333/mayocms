import { describe, expect, it } from 'vitest';
import { SYSTEM_NAV_ITEMS, isNavItemVisible } from '../../src/admin/components/AdminLayout.js';

// Comments and Forms follow permissions, not role ids (AUTH-RBAC-002).
describe('admin menu follows the server rules', () => {
  const labels = (role: string, permissions: string[]) => SYSTEM_NAV_ITEMS.filter((i) => isNavItemVisible(i, { role, permissions })).map((i) => i.label);

  it('hides Forms and Comments from an author without the permissions', () => {
    const shown = labels('author', ['posts:read', 'posts:update', 'posts:create']);
    expect(shown).not.toContain('Forms');
    expect(shown).not.toContain('Comments');
  });

  it('shows Comments to a custom role that holds comments:moderate, but not Users', () => {
    const shown = labels('moderator', ['posts:update', 'comments:moderate']);
    expect(shown).toContain('Comments');
    expect(shown).not.toContain('Forms');
    expect(shown).not.toContain('Users');
  });

  it('shows them to editors, admins and super-admins', () => {
    for (const role of ['editor', 'admin', 'super-admin']) {
      const shown = labels(role, ['posts:read', 'comments:moderate', 'forms:manage']);
      expect(shown, role).toContain('Forms');
      expect(shown, role).toContain('Comments');
    }
  });
});

// Scan B21: everyone who can sign in to the admin manages their own 2FA, passkeys and app passwords.
describe('own account security screen', () => {
  const items = (role: string, permissions: string[]) => SYSTEM_NAV_ITEMS.filter((i) => isNavItemVisible(i, { role, permissions }));

  it('is in the menu for every role, without users:manage', () => {
    for (const [role, permissions] of [
      ['editor', ['posts:read', 'posts:create', 'posts:update', 'posts:publish']],
      ['author', ['posts:read', 'posts:create']],
      ['contributor', ['posts:read']],
      ['subscriber', []],
      ['admin', ['users:manage']],
    ] as const) {
      const account = items(role, [...permissions]).find((i) => i.path === '/admin/account');
      expect(account, role).toBeDefined();
      expect(account!.requiredPermission, role).toBeUndefined();
    }
  });
});

// QA U26: developer screens are folded under "Advanced"; everyday ones stay in the main list.
describe('admin menu: developer items are grouped under Advanced', () => {
  it('folds the developer screens and keeps the everyday ones', () => {
    const adv = SYSTEM_NAV_ITEMS.filter((i) => i.advanced).map((i) => i.label);
    expect(adv).toEqual(expect.arrayContaining(['Routes', 'Webhooks', 'Models', 'Post Types & Fields', 'Audit log', 'AI Assistant', 'AI Proposals', 'AI Policy & Log']));
    for (const everyday of ['Themes', 'Menus', 'Media', 'Settings', 'Plugins', 'Users', 'Comments']) expect(adv).not.toContain(everyday);
  });
});

// Helper tables of a plugin must not fill the "Data" menu; models the plugin links from its own menu, and models of the site, stay as they are.
describe('Data menu list', () => {
  const m = (slug: string, file?: string) => ({ slug, label: slug, file }) as never;

  it('leaves out plugin-owned models the plugin does not link, keeps site models', async () => {
    const { dataMenuModels } = await import('../../src/admin/components/AdminLayout.js');
    const models = [m('notes'), m('shop_orders_log', 'plugin:shop'), m('forms_sent', 'plugin:forms'), m('team', 'models/team.json')];
    const shown = dataMenuModels(models, new Set(['/admin/data/forms_sent'])).map((x: { slug: string }) => x.slug);
    expect(shown).toEqual(['notes', 'team']);
  });
});
