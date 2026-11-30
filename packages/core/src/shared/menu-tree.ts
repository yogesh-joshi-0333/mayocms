/**
 * @module shared/menu-tree.ts
 * @description Ordering rules for navigation menu items (flat list + parentId, one submenu level).
 * Used by the admin menu builder; kept pure so it can be unit-tested.
 */

export interface MenuTreeItem {
  id: string;
  parentId?: string | null;
}

/** Returns items in display order: each top-level item followed by its children. Orphans become top-level. */
export function treeOrder<T extends MenuTreeItem>(items: T[]): T[] {
  const ids = new Set(items.map((i) => i.id));
  const fixed = items.map((i) => (i.parentId && !ids.has(i.parentId) ? { ...i, parentId: null } : i));
  return fixed.filter((i) => !i.parentId).flatMap((top) => [top, ...fixed.filter((c) => c.parentId === top.id)]);
}

/** Moves an item one step up (-1) or down (+1) among its siblings; top-level items carry their children. */
export function moveItem<T extends MenuTreeItem>(items: T[], id: string, dir: -1 | 1): T[] {
  const item = items.find((i) => i.id === id);
  if (!item) return items;
  const siblings = items.filter((i) => (i.parentId ?? null) === (item.parentId ?? null));
  const at = siblings.indexOf(item);
  const swap = siblings[at + dir];
  if (!swap) return items;
  siblings[at] = swap;
  siblings[at + dir] = item;
  const others = items.filter((i) => (i.parentId ?? null) !== (item.parentId ?? null));
  return treeOrder([...siblings, ...others]);
}

/**
 * Drag-and-drop: places `dragId` just before `targetId`, as the target's sibling.
 * An item that has children can only stay top-level, so it is placed before the target's top-level item.
 */
export function dropBefore<T extends MenuTreeItem>(items: T[], dragId: string, targetId: string): T[] {
  const drag = items.find((i) => i.id === dragId);
  let target = items.find((i) => i.id === targetId);
  if (!drag || !target || drag.id === target.id) return items;
  const hasChildren = items.some((i) => i.parentId === drag.id);
  if (hasChildren && target.parentId) target = items.find((i) => i.id === target!.parentId) ?? target;
  if (target.id === drag.id) return items;
  const moved = { ...drag, parentId: target.parentId ?? null };
  const rest = items.filter((i) => i.id !== drag.id);
  rest.splice(rest.indexOf(target), 0, moved);
  return treeOrder(rest);
}

/** Makes `id` a child of `parentId` (or top-level when null). Refused when it would nest two levels. */
export function setParent<T extends MenuTreeItem>(items: T[], id: string, parentId: string | null): T[] {
  if (parentId) {
    const parent = items.find((i) => i.id === parentId);
    if (!parent || parent.parentId || parentId === id || items.some((i) => i.parentId === id)) return items;
  }
  const moved = items.map((i) => (i.id === id ? { ...i, parentId } : i));
  // Put it at the end of its new sibling group.
  const item = moved.find((i) => i.id === id)!;
  return treeOrder([...moved.filter((i) => i.id !== id), item]);
}
