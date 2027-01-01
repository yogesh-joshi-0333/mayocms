/**
 * @module shared/white-label.ts
 * @description White-label kit helpers (task 170) and client layout limits (task 171),
 * shared by the admin, the settings API and the content API so they cannot drift.
 *
 * Hidden menus: an agency can hide admin menu entries a client does not need.
 * Dashboard, Settings and My account can never be hidden, so nobody can lock
 * themselves (or their client) out of fixing the setting. Hiding a menu is
 * presentation only; permissions still decide what a user may actually do.
 *
 * Layout lock: roles named in `layoutLockedRoles` may change words and
 * pictures in existing blocks, but may not add, remove, reorder or restyle
 * blocks. The server enforces this on save; the super-admin is never locked.
 */

/** Menu ids an owner may hide. The id is the last part of the admin path. */
export const HIDEABLE_ADMIN_MENUS = [
  'categories', 'tags', 'media', 'comments', 'forms', 'themes', 'theme-builder',
  'customise', 'menus', 'widgets', 'redirects', 'routes', 'plugins', 'marketplace',
  'webhooks', 'payments', 'users', 'audit', 'tools', 'updates', 'schema',
  'models', 'assistant', 'proposals', 'ai-settings',
] as const;

const HIDEABLE = new Set<string>(HIDEABLE_ADMIN_MENUS);

/** Parses the saved comma list; unknown or never-hideable ids are dropped. */
export function parseHiddenAdminMenus(value: string | undefined | null): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const id = part.trim().toLowerCase();
    if (HIDEABLE.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** True when every id in the list is a hideable menu (for settings validation). */
export function hiddenAdminMenusAreValid(value: string): boolean {
  return value.split(',').every((p) => p.trim() === '' || HIDEABLE.has(p.trim().toLowerCase()));
}

/** Menu id for an admin path: `/admin/media` -> `media`, `/admin/ai/assistant` -> `assistant`. */
export function adminMenuId(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  if (last === 'category') return 'categories';
  if (last === 'post_tag') return 'tags';
  if (last === 'settings' && parts[parts.length - 2] === 'ai') return 'ai-settings';
  return last;
}

/** Parses the saved comma list of layout-locked role ids. */
export function parseLayoutLockedRoles(value: string | undefined | null): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const role = part.trim().toLowerCase();
    if (/^[a-z0-9_-]{1,64}$/.test(role) && role !== 'super-admin' && !out.includes(role)) out.push(role);
  }
  return out;
}

export function isLayoutLockedRole(roleId: string, value: string | undefined | null): boolean {
  if (roleId === 'super-admin') return false;
  return parseLayoutLockedRoles(value).includes(roleId);
}

/**
 * Block attributes a layout-locked user may change: words, links and pictures.
 * Everything else (level, alignment, style, layout, columns, design HTML/CSS…)
 * is part of the layout and must stay exactly as it was.
 */
const EDITABLE_ATTRS = new Set([
  'src', 'alt', 'caption', 'title', 'href', 'url', 'text', 'label', 'mediaId',
  'featuredImageUrl', 'poster', 'description',
]);

type Block = { type?: unknown; attrs?: unknown; content?: unknown; text?: unknown };

function signature(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return null;
  const parts: string[] = [];
  const walk = (node: unknown): boolean => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    const b = node as Block;
    if (typeof b.type !== 'string') return false;
    const attrs = (b.attrs && typeof b.attrs === 'object' && !Array.isArray(b.attrs))
      ? b.attrs as Record<string, unknown> : {};
    const fixed = Object.keys(attrs).sort()
      .filter((k) => !EDITABLE_ATTRS.has(k))
      .map((k) => `${k}=${JSON.stringify(attrs[k])}`);
    // Any other node field (marks, style, ...) is layout too: only the words
    // in `text` may change, so a locked role cannot restyle through a field
    // this check does not know about.
    const record = b as Record<string, unknown>;
    const other = Object.keys(record).sort()
      .filter((k) => !['type', 'attrs', 'content', 'text'].includes(k))
      .map((k) => `${k}=${JSON.stringify(record[k])}`);
    parts.push(`${b.type}(${fixed.join(',')}){${other.join(',')}}`);
    if (b.content !== undefined) {
      if (!Array.isArray(b.content)) return false;
      parts.push('[');
      for (const child of b.content) if (!walk(child)) return false;
      parts.push(']');
    }
    return true;
  };
  for (const block of blocks) if (!walk(block)) return null;
  return parts.join(' ');
}

/**
 * Null when `after` keeps the layout of `before` (only words/pictures changed),
 * otherwise a plain message naming the limit. Unreadable block data counts as
 * a layout change, so a locked role cannot slip a new shape past the check.
 */
export function layoutChangeViolation(before: unknown, after: unknown): string | null {
  const a = signature(before);
  const b = signature(after);
  if (a !== null && a === b) return null;
  return 'Your role may change words and pictures, but the layout of this page is locked. Ask an admin to change the layout.';
}
