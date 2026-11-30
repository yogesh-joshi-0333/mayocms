import { describe, it, expect } from 'vitest';
import { dropBefore, moveItem, setParent, treeOrder } from '../../src/shared/menu-tree.js';

const ids = (items: Array<{ id: string; parentId?: string | null }>) =>
  items.map((i) => (i.parentId ? `${i.parentId}>${i.id}` : i.id)).join(' ');

const base = [
  { id: 'home' },
  { id: 'about' },
  { id: 'team', parentId: 'about' },
  { id: 'jobs', parentId: 'about' },
  { id: 'blog' },
];

describe('menu tree ordering', () => {
  it('orders children right after their parent and frees orphans', () => {
    expect(ids(treeOrder([{ id: 'x', parentId: 'a' }, { id: 'a' }, { id: 'y', parentId: 'gone' }]))).toBe('a a>x y');
  });

  it('moves top-level items with their children, and children within their parent', () => {
    expect(ids(moveItem(base, 'about', -1))).toBe('about about>team about>jobs home blog');
    expect(ids(moveItem(base, 'jobs', -1))).toBe('home about about>jobs about>team blog');
    expect(moveItem(base, 'home', -1)).toBe(base); // already first
  });

  it('drag-and-drop adopts the target parent; parents stay top-level', () => {
    expect(ids(dropBefore(base, 'blog', 'team'))).toBe('home about about>blog about>team about>jobs');
    expect(ids(dropBefore(base, 'team', 'home'))).toBe('team home about about>jobs blog');
    expect(ids(dropBefore(base, 'about', 'blog'))).toBe('home about about>team about>jobs blog');
    expect(ids(dropBefore(base, 'about', 'team'))).toBe(ids(base));
  });

  it('allows only one submenu level', () => {
    expect(ids(setParent(base, 'blog', 'about'))).toBe('home about about>team about>jobs about>blog');
    expect(setParent(base, 'blog', 'team')).toBe(base); // team is itself a child
    expect(setParent(base, 'about', 'home')).toBe(base); // about has children
    expect(ids(setParent(base, 'team', null))).toBe('home about about>jobs blog team');
  });
});
