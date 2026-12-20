import { describe, expect, it } from 'vitest';
import { SYSTEM_NAV_ITEMS, isNavItemVisible } from '../../src/admin/components/AdminLayout.js';

// Security follow-up F20: the menu must not offer screens the server refuses (Forms and Comments are editor-level).
describe('admin menu follows the server rules', () => {
  const labels = (role: string, permissions: string[]) => SYSTEM_NAV_ITEMS.filter((i) => isNavItemVisible(i, { role, permissions })).map((i) => i.label);

  it('hides Forms and Comments from an author, even though the role has the permissions', () => {
    const shown = labels('author', ['posts:read', 'posts:update', 'posts:create']);
    expect(shown).not.toContain('Forms');
    expect(shown).not.toContain('Comments');
  });

  it('shows them to editors, admins and super-admins', () => {
    for (const role of ['editor', 'admin', 'super-admin']) {
      const shown = labels(role, ['posts:read', 'posts:update']);
      expect(shown, role).toContain('Forms');
      expect(shown, role).toContain('Comments');
    }
  });
});
