import { describe, expect, it } from 'vitest';
import {
  ADMIN_VIEWS,
  ADMIN_VIEW_IDS,
  ADMIN_VIEW_STORAGE_KEY,
  DEFAULT_ADMIN_VIEW,
  applyAdminView,
  getStoredAdminView,
  isAdminViewId,
} from '../../src/admin/admin-view.js';
import { contrastRatio } from '../../src/shared/contrast.js';

const rgb = (triplet: string) => `#${triplet.split(' ').map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
const fakeRoot = () => {
  const props = new Map<string, string>();
  return {
    dataset: {} as Record<string, string>,
    style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k) },
    props,
  };
};

describe('admin view ids', () => {
  it('accepts only known views', () => {
    for (const id of ADMIN_VIEW_IDS) expect(isAdminViewId(id)).toBe(true);
    for (const bad of ['', 'Glass', 'classic ', '__proto__', 'constructor', null, undefined, 3, {}]) expect(isAdminViewId(bad)).toBe(false);
  });

  it('keeps the default view free of overrides, so it looks exactly as before', () => {
    expect(DEFAULT_ADMIN_VIEW).toBe('glass');
    expect(ADMIN_VIEWS.glass.tokens).toEqual({});
  });
});

describe('saved choice', () => {
  it('reads a saved view, and falls back for anything else', () => {
    const store = (value: string | null) => ({ getItem: (k: string) => (k === ADMIN_VIEW_STORAGE_KEY ? value : null) });
    expect(getStoredAdminView(store('classic'))).toBe('classic');
    expect(getStoredAdminView(store('commerce'))).toBe('commerce');
    expect(getStoredAdminView(store('<script>'))).toBe('glass');
    expect(getStoredAdminView(store(null))).toBe('glass');
    expect(getStoredAdminView(undefined)).toBe('glass');
    expect(getStoredAdminView({ getItem: () => { throw new Error('blocked'); } })).toBe('glass');
  });
});

describe('applyAdminView', () => {
  it('sets the view and its tokens, and removes them again when going back to the default', () => {
    const root = fakeRoot();
    expect(applyAdminView('classic', { root: root as unknown as HTMLElement })).toBe('classic');
    expect(root.dataset.adminView).toBe('classic');
    expect(root.props.get('--ink-100')).toBe(ADMIN_VIEWS.classic.tokens['--ink-100']);
    applyAdminView('commerce', { root: root as unknown as HTMLElement });
    expect(root.props.get('--page-top')).toBe('#0b0b0c');
    applyAdminView('glass', { root: root as unknown as HTMLElement });
    expect(root.dataset.adminView).toBe('glass');
    expect(root.props.size).toBe(0);
  });

  it('falls back to the default for an unknown id and never saves it', () => {
    const root = fakeRoot();
    const saved: string[] = [];
    expect(applyAdminView('evil', { root: root as unknown as HTMLElement, remember: true, storage: { setItem: (_k, v) => void saved.push(v) } })).toBe('glass');
    expect(saved).toEqual(['glass']);
  });

  it('does not fail when storage is blocked', () => {
    const root = fakeRoot();
    expect(() => applyAdminView('classic', { root: root as unknown as HTMLElement, remember: true, storage: { setItem: () => { throw new Error('blocked'); } } })).not.toThrow();
  });
});

describe('every view stays readable (WCAG AA, 4.5:1)', () => {
  const surfaces: Record<string, string[]> = { classic: ['#ffffff', '#f1f3f5'], commerce: ['#ffffff'] };
  for (const [view, backgrounds] of Object.entries(surfaces)) {
    it(`${view}: body and secondary text on its surfaces`, () => {
      const tokens = ADMIN_VIEWS[view as 'classic' | 'commerce'].tokens;
      for (const bg of backgrounds) {
        for (const name of ['--ink-100', '--ink-200', '--ink-300', '--ink-400', '--ink-500', '--blue-300', '--blue-400']) {
          const ratio = contrastRatio(rgb(tokens[name]!), bg);
          expect(ratio, `${view} ${name} on ${bg} is ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  it('commerce: light text on its dark frame', () => {
    expect(contrastRatio('#ffffff', ADMIN_VIEWS.commerce.tokens['--page-top']!)).toBeGreaterThanOrEqual(12);
  });
});
