import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildScreenItems,
  createLatestGate,
  flattenGroups,
  isPaletteShortcut,
  matchScreenItems,
  mergeGroups,
  moveActiveIndex,
  searchParamFromUrl,
  type PaletteGroup,
} from '../../src/admin/command-palette.js';
import { CommandPaletteView } from '../../src/admin/components/CommandPalette.js';
import { SYSTEM_NAV_ITEMS } from '../../src/admin/components/AdminLayout.js';

const postTypes = [
  { slug: 'post', singularName: 'Post', pluralName: 'Posts' },
  { slug: 'page', singularName: 'Page', pluralName: 'Pages' },
];
const contributor = { role: 'contributor', permissions: ['posts:read', 'posts:create', 'posts:update', 'media:read'] };
const superAdmin = { role: 'super-admin', permissions: [] as string[] };

const screensFor = (user: { role: string; permissions: string[] }) =>
  buildScreenItems({ user, navItems: SYSTEM_NAV_ITEMS, postTypes, models: [{ slug: 'events', label: 'Events' }], pluginMenus: [] });

describe('command palette screens (ADM-SEARCH-001)', () => {
  it('offers only the screens the role may open', () => {
    const paths = screensFor(contributor).map((i) => i.path);
    expect(paths).toContain('/admin');
    expect(paths).toContain('/admin/content/page');
    expect(paths).toContain('/admin/content/page/new');
    expect(paths).toContain('/admin/media');
    expect(paths).toContain('/admin/account');
    // No permission, no screen: the palette must not advertise them.
    expect(paths).not.toContain('/admin/users');
    expect(paths).not.toContain('/admin/settings');
    expect(paths).not.toContain('/admin/plugins');
    expect(screensFor(superAdmin).map((i) => i.path)).toContain('/admin/users');
  });

  it('an update-only role sees content lists but no new-item commands', () => {
    const paths = screensFor({ role: 'custom', permissions: ['posts:read', 'posts:update'] }).map((i) => i.path);
    expect(paths).toContain('/admin/content/post');
    expect(paths).not.toContain('/admin/content/post/new');
  });

  it('hides content screens and new-item commands without a writing permission', () => {
    const paths = screensFor({ role: 'subscriber', permissions: ['posts:read'] }).map((i) => i.path);
    expect(paths).not.toContain('/admin/content/post');
    expect(paths).not.toContain('/admin/content/post/new');
    // Reading posts is not enough for the media library: the server refuses it too.
    expect(paths).not.toContain('/admin/media');
  });

  it("typing 'new page' puts the new page editor first", () => {
    const matches = matchScreenItems(screensFor(contributor), 'new page');
    expect(matches[0]).toMatchObject({ title: 'New Page', path: '/admin/content/page/new' });
    expect(matchScreenItems(screensFor(contributor), 'new post')[0]?.path).toBe('/admin/content/post/new');
  });

  it('matches every word, ranks exact and prefix matches first, and caps at 8', () => {
    const items = screensFor(superAdmin);
    expect(matchScreenItems(items, '').length).toBeLessThanOrEqual(8);
    expect(matchScreenItems(items, 'users')[0]?.path).toBe('/admin/users');
    expect(matchScreenItems(items, 'media library')[0]?.path).toBe('/admin/media');
    expect(matchScreenItems(items, 'zzz-no-such-screen')).toEqual([]);
    // A word that matches nothing removes the item, even when the other word matches.
    expect(matchScreenItems(items, 'new zzz')).toEqual([]);
  });

  it('includes model and plugin screens once, without duplicate paths', () => {
    const items = buildScreenItems({
      user: superAdmin,
      navItems: SYSTEM_NAV_ITEMS,
      postTypes,
      models: [{ slug: 'events', label: 'Events' }],
      pluginMenus: [{ label: 'Shop', items: [{ label: 'Orders', path: '/admin/p/shop/orders' }, { label: 'Media again', path: '/admin/media' }] }],
    });
    expect(items.filter((i) => i.path === '/admin/media')).toHaveLength(1);
    expect(matchScreenItems(items, 'orders')[0]?.path).toBe('/admin/p/shop/orders');
    expect(matchScreenItems(items, 'events')[0]?.path).toBe('/admin/data/events');
  });
});

describe('command palette groups and keyboard', () => {
  const groups: PaletteGroup[] = [
    { id: 'media', label: 'Media', items: [{ id: 'm1', title: 'cover.png', path: '/admin/media' }] },
    { id: 'content', label: 'Content', items: [{ id: 'c1', title: 'Hello', path: '/admin/content/post/edit/1' }] },
    { id: 'users', label: 'Users', items: [] },
  ];

  it('orders Screens, Content, Users, Media and drops empty groups', () => {
    const merged = mergeGroups([{ id: 's1', title: 'Dashboard', path: '/admin' }], groups);
    expect(merged.map((g) => g.id)).toEqual(['screens', 'content', 'media']);
    expect(flattenGroups(merged).map((f) => f.item.id)).toEqual(['s1', 'c1', 'm1']);
  });

  it('caps every group at 8 even if the server sends more', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, title: `Item ${i}`, path: `/admin/${i}` }));
    const merged = mergeGroups(many, [{ id: 'content', label: 'Content', items: many }]);
    expect(merged.map((g) => g.items.length)).toEqual([8, 8]);
  });

  it('moves the active row with wrap-around, Home/End and Page keys', () => {
    expect(moveActiveIndex(0, 3, 'ArrowDown')).toBe(1);
    expect(moveActiveIndex(2, 3, 'ArrowDown')).toBe(0);
    expect(moveActiveIndex(0, 3, 'ArrowUp')).toBe(2);
    expect(moveActiveIndex(1, 3, 'Home')).toBe(0);
    expect(moveActiveIndex(1, 3, 'End')).toBe(2);
    expect(moveActiveIndex(0, 20, 'PageDown')).toBe(8);
    expect(moveActiveIndex(15, 20, 'PageDown')).toBe(19);
    expect(moveActiveIndex(15, 20, 'PageUp')).toBe(7);
    expect(moveActiveIndex(0, 0, 'ArrowDown')).toBe(-1);
    expect(moveActiveIndex(1, 3, 'x')).toBe(1);
  });

  it('opens on Ctrl+K and Cmd+K only', () => {
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })).toBe(true);
    expect(isPaletteShortcut({ key: 'K', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false })).toBe(true);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false })).toBe(false);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toBe(false);
    expect(isPaletteShortcut({ key: 'k', ctrlKey: true, metaKey: false, shiftKey: false, altKey: true })).toBe(false);
  });

  it('only the newest search answer may be shown', () => {
    const gate = createLatestGate();
    const first = gate.begin();
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
    gate.invalidate();
    expect(gate.isCurrent(second)).toBe(false);
  });

  it('reads a capped search word from an admin address', () => {
    expect(searchParamFromUrl('?search=ada')).toBe('ada');
    expect(searchParamFromUrl('')).toBe('');
    expect(searchParamFromUrl('?other=1')).toBe('');
    expect(searchParamFromUrl(`?search=${'x'.repeat(150)}`)).toHaveLength(100);
  });
});

describe('command palette markup', () => {
  const noop = () => {};
  const render = (over: Partial<Parameters<typeof CommandPaletteView>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(CommandPaletteView, {
        query: 'ada',
        groups: [
          { id: 'screens', label: 'Screens', items: [{ id: 's1', title: 'Dashboard', path: '/admin' }] },
          { id: 'content', label: 'Content', items: [{ id: 'c1', title: 'Ada story', subtitle: 'Post · draft', path: '/admin/content/post/edit/1' }] },
        ],
        activeId: 'content:c1',
        loading: false,
        error: null,
        onQueryChange: noop,
        onSelect: noop,
        onClose: noop,
        onActiveChange: noop,
        onKeyDown: noop,
        ...over,
      })
    );

  it('is a modal combobox with a labelled listbox, groups and a selected option', () => {
    const html = render();
    expect(html).toMatch(/role="dialog"[^>]*aria-modal="true"/);
    expect(html).toMatch(/role="combobox"[^>]*aria-expanded="true"[^>]*aria-controls="mayo-palette-listbox"/);
    expect(html).toMatch(/aria-activedescendant="mayo-palette-option-content-c1"/);
    expect(html).toMatch(/role="listbox"[^>]*id="mayo-palette-listbox"/);
    expect(html).toContain('Screens');
    expect(html).toContain('Content');
    expect(html).not.toContain('>Users<');
    expect(html).toMatch(/role="option"[^>]*id="mayo-palette-option-content-c1"[^>]*aria-selected="true"/);
    expect(html).toMatch(/role="option"[^>]*id="mayo-palette-option-screens-s1"[^>]*aria-selected="false"/);
    expect(html).toContain('Ada story');
    expect(html).toContain('Post · draft');
  });

  it('says when nothing matches and when the search failed', () => {
    expect(render({ groups: [], activeId: null })).toMatch(/No results for/);
    expect(render({ groups: [], activeId: null, error: 'Search failed. Try again.' })).toMatch(/role="alert"[^>]*>Search failed/);
    expect(render({ loading: true })).toMatch(/Searching/);
  });
});
