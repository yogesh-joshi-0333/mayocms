import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveAdminRoute, safeReturnPath, rememberReturnPath, takeReturnPath } from '../../src/admin/route-access.js';
import { SYSTEM_NAV_ITEMS, adminPageTitle } from '../../src/admin/components/AdminLayout.js';
import { NotFoundView, AccessDeniedView } from '../../src/admin/views/RouteErrorViews.js';
import { EmptyState } from '../../src/admin/components/EmptyState.js';

const base = { postTypeSlugs: ['post', 'page'], modelSlugs: ['events'], pluginPagePaths: ['/admin/p/shop/orders'], pluginTaxonomyPaths: ['/admin/taxonomies/brand'] };
const admin = { role: 'super-admin', permissions: [] };
const editor = { role: 'editor', permissions: ['posts:read', 'posts:create', 'media:read'] };

describe('admin route table (ADM-ROUTE-001)', () => {
  it('every menu item has a page title and the title table has no strays', () => {
    for (const item of SYSTEM_NAV_ITEMS) expect(adminPageTitle(item.path)).toBeTruthy();
    expect(adminPageTitle('/admin')).toBe('Dashboard');
    expect(adminPageTitle('/admin/nope')).toBeUndefined();
    expect(new Set(SYSTEM_NAV_ITEMS.map((i) => i.path)).size).toBe(SYSTEM_NAV_ITEMS.length);
  });

  it('shows the page when the role may open it', () => {
    expect(resolveAdminRoute('/admin', { ...base, user: editor })).toBe('ok');
    expect(resolveAdminRoute('/admin/media', { ...base, user: editor })).toBe('ok');
    expect(resolveAdminRoute('/admin/content/post/new', { ...base, user: editor })).toBe('ok');
    expect(resolveAdminRoute('/admin/p/shop/orders', { ...base, user: editor })).toBe('ok');
    expect(resolveAdminRoute('/admin/settings/', { ...base, user: admin })).toBe('ok');
  });

  it('shows Access denied for every page the role lacks permission for', () => {
    for (const item of SYSTEM_NAV_ITEMS.filter((i) => i.requiredPermission === 'settings:manage')) {
      expect(resolveAdminRoute(item.path, { ...base, user: editor })).toBe('forbidden');
    }
    expect(resolveAdminRoute('/admin/users', { ...base, user: editor })).toBe('forbidden');
    expect(resolveAdminRoute('/admin/account', { ...base, user: editor })).toBe('ok');
  });

  it('shows Page not found for unknown addresses', () => {
    for (const p of ['/admin/nothing', '/admin/content/ghost', '/admin/data/ghost', '/admin/p/x/y', '/admin/taxonomies/ghost', '/admin/users/extra']) {
      expect(resolveAdminRoute(p, { ...base, user: admin })).toBe('not-found');
    }
  });

  it('the error screens say what happened', () => {
    expect(renderToStaticMarkup(createElement(NotFoundView, { onNavigate: () => {} }))).toMatch(/Page not found/);
    expect(renderToStaticMarkup(createElement(AccessDeniedView, { onNavigate: () => {} }))).toMatch(/Access denied/);
  });
});

describe('return to the original address after sign-in', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  it('remembers an admin address once', () => {
    rememberReturnPath('/admin/content/post/edit/9?tab=seo');
    expect(takeReturnPath()).toBe('/admin/content/post/edit/9?tab=seo');
    expect(takeReturnPath()).toBeNull();
  });
  it('refuses other sites and the login page', () => {
    for (const bad of ['https://evil.test/admin', '//evil.test', '/other', '/admin/login', '/admin\\evil', null, '']) {
      expect(safeReturnPath(bad as string | null)).toBeNull();
    }
  });
});

describe('empty screens teach (B6)', () => {
  it('shows what the list is for and the first action', () => {
    const html = renderToStaticMarkup(createElement(EmptyState, { title: 'No x yet.', purpose: 'X are for y.', actionLabel: 'New x', onAction: () => {} }));
    expect(html).toMatch(/No x yet\./);
    expect(html).toMatch(/X are for y\./);
    expect(html).toMatch(/New x/);
  });
  it('every admin list view uses the shared component, not a bare "No ..." line', () => {
    const views = ['Forms', 'Webhooks', 'ContentList', 'Comments', 'Marketplace', 'AuditLog', 'Models', 'Payments', 'Redirects', 'Routes', 'ModelRecords', 'Menus'];
    for (const v of views) {
      const src = readFileSync(new URL(`../../src/admin/views/${v}View.tsx`, import.meta.url), 'utf8');
      expect(src, v).toMatch(/<EmptyState\s/);
    }
  });
});
