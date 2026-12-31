/**
 * @module admin/taxonomy-tree.ts
 * @description Ordering helpers for hierarchical terms (task 61): a flat
 * parent-first list with depth for indented pickers, cycle-safe parent
 * choices, and name/slug filtering. Orphaned or cyclic rows still appear
 * (once) instead of vanishing from the admin.
 */

export interface TreeTerm {
  id: string;
  name: string;
  slug: string;
  parentId?: string | null;
}

export interface FlatTerm<T extends TreeTerm> {
  term: T;
  depth: number;
}

export type TermSort = 'own' | 'name' | 'slug' | 'posts';
/** The order the site owner chose by moving rows. */
export const OWN_ORDER: { field: TermSort; direction: 'asc' | 'desc' } = { field: 'own', direction: 'asc' };

/** Compares siblings for a pressed column title; 0 keeps the owner's order, because sorting is stable. */
export function termCompare(sort: { field: TermSort; direction: 'asc' | 'desc' }): (a: TreeTerm & { postCount?: number }, b: TreeTerm & { postCount?: number }) => number {
  const sign = sort.direction === 'asc' ? 1 : -1;
  return (a, b) => {
    if (sort.field === 'own') return 0;
    if (sort.field === 'posts') return sign * ((a.postCount ?? 0) - (b.postCount ?? 0));
    return sign * a[sort.field].localeCompare(b[sort.field]);
  };
}

/** Parents before children, siblings by name (or in the given order); every term appears exactly once. */
export function flattenTerms<T extends TreeTerm>(terms: T[], compare: (a: T, b: T) => number = (a, b) => a.name.localeCompare(b.name)): FlatTerm<T>[] {
  const byParent = new Map<string | null, T[]>();
  const ids = new Set(terms.map((t) => t.id));
  for (const term of terms) {
    const parent = term.parentId && ids.has(term.parentId) && term.parentId !== term.id ? term.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), term]);
  }
  for (const siblings of byParent.values()) siblings.sort(compare);
  const out: FlatTerm<T>[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const term of byParent.get(parent) ?? []) {
      if (seen.has(term.id)) continue;
      seen.add(term.id);
      out.push({ term, depth });
      walk(term.id, depth + 1);
    }
  };
  walk(null, 0);
  // Anything left is in a parent cycle: show it at the top level.
  for (const term of terms) {
    if (!seen.has(term.id)) {
      seen.add(term.id);
      out.push({ term, depth: 0 });
    }
  }
  return out;
}

/** Ids that may not become `termId`'s parent: itself and its descendants. */
export function termDescendants<T extends TreeTerm>(terms: T[], termId: string): Set<string> {
  const blocked = new Set<string>([termId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const term of terms) {
      if (term.parentId && blocked.has(term.parentId) && !blocked.has(term.id)) {
        blocked.add(term.id);
        grew = true;
      }
    }
  }
  return blocked;
}

/** Terms matching a search word in name or slug (all terms when blank). */
export function filterTerms<T extends TreeTerm>(terms: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return terms;
  return terms.filter((t) => t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q));
}
