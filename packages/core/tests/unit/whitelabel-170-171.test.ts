import { describe, expect, it } from 'vitest';
import {
  HIDEABLE_ADMIN_MENUS,
  adminMenuId,
  layoutChangeViolation,
  parseHiddenAdminMenus,
} from '../../src/shared/white-label.js';
import { SYSTEM_NAV_ITEMS, isNavItemVisible } from '../../src/admin/components/AdminLayout.js';

describe('white-label hidden menus leftovers (170)', () => {
  it('every system menu except Settings and My account can be hidden', () => {
    for (const item of SYSTEM_NAV_ITEMS) {
      const id = adminMenuId(item.path);
      if (id === 'settings' || id === 'account') {
        expect(HIDEABLE_ADMIN_MENUS, item.path).not.toContain(id);
      } else {
        expect(HIDEABLE_ADMIN_MENUS, item.path).toContain(id);
      }
    }
    expect(parseHiddenAdminMenus('widgets, media')).toEqual(['widgets', 'media']);
  });

  it('hidden menus never hide anything from the super-admin (owner)', () => {
    const all = HIDEABLE_ADMIN_MENUS.join(',');
    for (const item of SYSTEM_NAV_ITEMS) {
      expect(isNavItemVisible(item, { role: 'super-admin', permissions: [] }, all), item.path).toBe(true);
    }
    const widgets = SYSTEM_NAV_ITEMS.find((i) => i.path === '/admin/widgets')!;
    expect(isNavItemVisible(widgets, { role: 'admin', permissions: ['settings:manage'] }, 'widgets')).toBe(false);
    const account = SYSTEM_NAV_ITEMS.find((i) => i.path === '/admin/account')!;
    expect(isNavItemVisible(account, { role: 'author', permissions: [] }, 'account,settings')).toBe(true);
  });
});

describe('client layout lock leftovers (171)', () => {
  const before = [
    { type: 'paragraph', content: [{ type: 'text', text: 'Old', marks: [{ type: 'bold' }] }] },
    { type: 'image', attrs: { src: '/a.jpg', alt: 'a' } },
  ];

  it('allows words and pictures with the same marks', () => {
    const after = [
      { type: 'paragraph', content: [{ type: 'text', text: 'New', marks: [{ type: 'bold' }] }] },
      { type: 'image', attrs: { src: '/b.jpg', alt: 'b' } },
    ];
    expect(layoutChangeViolation(before, after)).toBeNull();
  });

  it('refuses restyling through marks or other node fields', () => {
    const remarked = [
      { type: 'paragraph', content: [{ type: 'text', text: 'Old', marks: [{ type: 'italic' }] }] },
      before[1],
    ];
    expect(layoutChangeViolation(before, remarked)).toMatch(/layout/i);
    const noMarks = [
      { type: 'paragraph', content: [{ type: 'text', text: 'Old' }] },
      before[1],
    ];
    expect(layoutChangeViolation(before, noMarks)).toMatch(/layout/i);
    const extraField = [
      { type: 'paragraph', style: 'color:red', content: [{ type: 'text', text: 'Old', marks: [{ type: 'bold' }] }] },
      before[1],
    ];
    expect(layoutChangeViolation(before, extraField)).toMatch(/layout/i);
  });
});
