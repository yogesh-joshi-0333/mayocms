/**
 * @module shared/comments.ts
 * @description Comment threading for themes: replies nested under their parent, oldest first.
 */

export interface ThreadableComment {
  id: string;
  parentId?: string | null;
}

/**
 * Depth-first order with a depth per comment (0 = top level, capped at 5 so a long reply
 * chain stays readable). A reply whose parent is missing from the list (pending, spam or
 * on another page) is shown at the top instead of vanishing, and a parent cycle cannot
 * loop: the second visit is treated as top level.
 */
export function threadComments<T extends ThreadableComment>(items: T[]): Array<{ comment: T; depth: number }> {
  const byId = new Map(items.map((c) => [c.id, c]));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const item of items) {
    const parentId = item.parentId && item.parentId !== item.id && byId.has(item.parentId) ? item.parentId : null;
    if (parentId) {
      const list = children.get(parentId) ?? [];
      list.push(item);
      children.set(parentId, list);
    } else {
      roots.push(item);
    }
  }
  const out: Array<{ comment: T; depth: number }> = [];
  const seen = new Set<string>();
  const walk = (item: T, depth: number): void => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    out.push({ comment: item, depth: Math.min(depth, 5) });
    for (const child of children.get(item.id) ?? []) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);
  // Anything left is part of a parent cycle with no root: show it rather than drop it.
  for (const item of items) walk(item, 0);
  return out;
}
