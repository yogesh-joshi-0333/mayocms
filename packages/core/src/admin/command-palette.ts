/**
 * The admin command palette (Ctrl/Cmd+K) logic that does not need the DOM: which screens the
 * signed-in user may open, how a typed word ranks them, how the Screens group merges with the
 * server's Content/Users/Media groups, keyboard movement, and the newest-answer-wins gate for
 * search replies. The server filters Content, Users and Media by permission; screens come from
 * the same menu table and permission check the sidebar uses, so the two cannot drift.
 */

import { canWriteContent } from './types';

export interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  /** Admin address opened when the item is chosen. */
  path: string;
  /** Extra words the item matches, beyond its title. */
  keywords?: string;
}

export interface PaletteGroup {
  id: string;
  label: string;
  items: PaletteItem[];
}

/** Most results shown per group. */
export const PALETTE_GROUP_LIMIT = 8;

const GROUP_ORDER = ['screens', 'content', 'users', 'media'] as const;

interface ScreenNavItem {
  path: string;
  label: string;
  title?: string;
  requiredPermission?: string;
}

export interface ScreenSources {
  user: { role: string; permissions: string[] };
  /** The fixed admin menu (SYSTEM_NAV_ITEMS). */
  navItems: ScreenNavItem[];
  postTypes: Array<{ slug: string; singularName: string; pluralName: string }>;
  models: Array<{ slug: string; label: string }>;
  pluginMenus: Array<{ label: string; items: Array<{ label: string; path: string }> }>;
}

function hasPermission(user: ScreenSources['user'], permission?: string): boolean {
  return !permission || user.role === 'super-admin' || user.permissions.includes(permission);
}

/**
 * Every screen the palette may offer this user, in menu order: the dashboard, a "New …"
 * command and a list screen per post type, the fixed menu, data models and plugin screens.
 * Content lists need a writing permission (posts:create or posts:update, the same gate
 * as the sidebar's Content section and the route table); "New …" needs posts:create.
 */
export function buildScreenItems({ user, navItems, postTypes, models, pluginMenus }: ScreenSources): PaletteItem[] {
  const items: PaletteItem[] = [{ id: 'screen:/admin', title: 'Dashboard', path: '/admin', keywords: 'home overview' }];
  if (hasPermission(user, 'posts:create')) {
    for (const type of postTypes) {
      items.push({
        id: `screen:/admin/content/${type.slug}/new`,
        title: `New ${type.singularName}`,
        subtitle: `Create a ${type.singularName.toLowerCase()}`,
        path: `/admin/content/${type.slug}/new`,
        keywords: `new create add ${type.singularName} ${type.pluralName}`,
      });
    }
  }
  if (canWriteContent(user)) {
    for (const type of postTypes) {
      items.push({
        id: `screen:/admin/content/${type.slug}`,
        title: type.pluralName,
        subtitle: 'Content list',
        path: `/admin/content/${type.slug}`,
        keywords: `${type.singularName} ${type.pluralName} content list`,
      });
    }
  }
  for (const item of navItems) {
    if (!hasPermission(user, item.requiredPermission)) continue;
    items.push({
      id: `screen:${item.path}`,
      title: item.title ?? item.label,
      path: item.path,
      keywords: `${item.label} ${item.title ?? ''}`,
    });
  }
  for (const model of models) {
    items.push({ id: `screen:/admin/data/${model.slug}`, title: model.label, subtitle: 'Data', path: `/admin/data/${model.slug}`, keywords: `${model.label} data records` });
  }
  for (const menu of pluginMenus) {
    for (const item of menu.items) {
      items.push({ id: `screen:${item.path}`, title: item.label, subtitle: menu.label, path: item.path, keywords: `${menu.label} ${item.label}` });
    }
  }
  // One entry per address: a plugin menu may link a screen the fixed menu already lists.
  const seen = new Set<string>();
  return items.filter((item) => (seen.has(item.path) ? false : (seen.add(item.path), true)));
}

/** How well one item matches the typed words; -1 when any word matches nothing. */
function matchScore(item: PaletteItem, words: string[]): number {
  const title = item.title.toLowerCase();
  const haystack = `${title} ${item.subtitle ?? ''} ${item.keywords ?? ''}`.toLowerCase();
  let score = 0;
  for (const word of words) {
    if (!haystack.includes(word)) return -1;
    if (title === word) score += 8;
    else if (title.startsWith(word)) score += 4;
    else if (title.split(/\s+/).some((part) => part.startsWith(word))) score += 2;
    else if (title.includes(word)) score += 1;
  }
  // "new page" typed in full beats a screen that merely contains both words.
  if (title === words.join(' ')) score += 16;
  else if (title.startsWith(words.join(' '))) score += 8;
  return score;
}

/** Screens matching the typed words, best first, at most 8. An empty search lists the first screens. */
export function matchScreenItems(items: PaletteItem[], query: string): PaletteItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.slice(0, PALETTE_GROUP_LIMIT);
  return items
    .map((item, index) => ({ item, index, score: matchScore(item, words) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, PALETTE_GROUP_LIMIT)
    .map((entry) => entry.item);
}

/**
 * The palette's groups in display order: Screens first (so Enter on "new page" opens the
 * editor even when content also matches), then the server's Content, Users and Media.
 * Empty groups are dropped and every group is capped at 8, whatever the server sent.
 */
export function mergeGroups(screenItems: PaletteItem[], serverGroups: PaletteGroup[]): PaletteGroup[] {
  const byId = new Map<string, PaletteGroup>();
  byId.set('screens', { id: 'screens', label: 'Screens', items: screenItems });
  for (const group of serverGroups) {
    if ((GROUP_ORDER as readonly string[]).includes(group.id) && group.id !== 'screens') byId.set(group.id, group);
  }
  return GROUP_ORDER.flatMap((id) => {
    const group = byId.get(id);
    if (!group || group.items.length === 0) return [];
    return [{ ...group, items: group.items.slice(0, PALETTE_GROUP_LIMIT) }];
  });
}

/** All items in display order, each with its group, for keyboard movement. */
export function flattenGroups(groups: PaletteGroup[]): Array<{ groupId: string; item: PaletteItem }> {
  return groups.flatMap((group) => group.items.map((item) => ({ groupId: group.id, item })));
}

/** Stable identity of one row across group refreshes. */
export function paletteRowKey(groupId: string, itemId: string): string {
  return `${groupId}:${itemId}`;
}

/** The row index a navigation key moves to: arrows wrap, Home/End jump, Page keys move by a group. */
export function moveActiveIndex(current: number, count: number, key: string): number {
  if (count <= 0) return -1;
  const at = current < 0 ? 0 : Math.min(current, count - 1);
  switch (key) {
    case 'ArrowDown':
      return (at + 1) % count;
    case 'ArrowUp':
      return (at - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    case 'PageDown':
      return Math.min(at + PALETTE_GROUP_LIMIT, count - 1);
    case 'PageUp':
      return Math.max(at - PALETTE_GROUP_LIMIT, 0);
    default:
      return current;
  }
}

/** Ctrl+K (Windows/Linux) or Cmd+K (macOS), with no other modifier. */
export function isPaletteShortcut(event: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k';
}

/**
 * Newest-answer-wins for search replies: each search takes the next token, and only the
 * reply holding the latest token may be shown. Closing the palette invalidates them all.
 */
export function createLatestGate(): { begin: () => number; isCurrent: (token: number) => boolean; invalidate: () => void } {
  let latest = 0;
  return {
    begin: () => ++latest,
    isCurrent: (token) => token === latest,
    invalidate: () => {
      latest++;
    },
  };
}

/** The `search` word an admin address carries (palette links land on a filtered list), capped. */
export function searchParamFromUrl(search: string): string {
  try {
    return (new URLSearchParams(search).get('search') ?? '').slice(0, 100);
  } catch {
    return '';
  }
}
