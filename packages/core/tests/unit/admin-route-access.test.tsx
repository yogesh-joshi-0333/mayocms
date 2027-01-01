import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveAdminRoute, safeReturnPath, rememberReturnPath, takeReturnPath, normalizeAdminPath, shellLoadError } from '../../src/admin/route-access.js';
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

  it('shows Access denied on content and visual-editor screens without a writing permission', () => {
    const subscriber = { role: 'subscriber', permissions: ['posts:read'] };
    for (const p of ['/admin/content/post', '/admin/content/post/new', '/admin/content/post/edit/9', '/admin/visual/post/9', '/admin/visual/post/template']) {
      expect(resolveAdminRoute(p, { ...base, user: subscriber }), p).toBe('forbidden');
    }
    // Writing permissions open them; settings managers open the visual template editor.
    expect(resolveAdminRoute('/admin/content/post/edit/9', { ...base, user: { role: 'custom', permissions: ['posts:update'] } })).toBe('ok');
    expect(resolveAdminRoute('/admin/visual/post/template', { ...base, user: { role: 'custom', permissions: ['settings:manage'] } })).toBe('ok');
    expect(resolveAdminRoute('/admin/visual/post/9', { ...base, user: editor })).toBe('ok');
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

describe('trailing-slash addresses open the same screen', () => {
  it('normalizes the path the screens match on', () => {
    expect(normalizeAdminPath('/admin/settings/')).toBe('/admin/settings');
    expect(normalizeAdminPath('/admin/content/post/')).toBe('/admin/content/post');
    expect(normalizeAdminPath('/admin/login/')).toBe('/admin/login');
    expect(normalizeAdminPath('/admin/')).toBe('/admin');
    expect(normalizeAdminPath('/admin')).toBe('/admin');
    expect(normalizeAdminPath('/')).toBe('/');
  });
  it('AdminApp matches screens on the normalized path, not the raw address', () => {
    const src = readFileSync(new URL('../../src/admin/AdminApp.tsx', import.meta.url), 'utf8');
    // Initial address, in-app navigation and the Back button all normalize.
    expect(src.match(/normalizeAdminPath\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(src).not.toContain('useState<string>(() => window.location.pathname)');
  });
});

describe('a failed shell load is not Page not found', () => {
  const none = { contentTypes: false, models: false, pluginPages: false };
  it('names what could not load for data, plugin and taxonomy addresses', () => {
    expect(shellLoadError('/admin/data/events', 'not-found', { ...none, models: true })).toBe('models');
    expect(shellLoadError('/admin/p/shop/orders', 'not-found', { ...none, pluginPages: true })).toBe('plugin pages');
    expect(shellLoadError('/admin/taxonomies/brand', 'not-found', { ...none, pluginPages: true })).toBe('plugin pages');
    expect(shellLoadError('/admin/content/post', 'not-found', { ...none, contentTypes: true })).toBe('content types');
    expect(shellLoadError('/admin/schema', 'ok', { ...none, contentTypes: true })).toBe('content types');
  });
  it('keeps Page not found when everything loaded, and never masks Access denied', () => {
    expect(shellLoadError('/admin/data/ghost', 'not-found', none)).toBeNull();
    expect(shellLoadError('/admin/taxonomies/category', 'not-found', { ...none, pluginPages: true })).toBeNull();
    expect(shellLoadError('/admin/data/events', 'forbidden', { ...none, models: true })).toBeNull();
    expect(shellLoadError('/admin/nothing', 'not-found', { contentTypes: true, models: true, pluginPages: true })).toBeNull();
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
  it('refuses login/reset variants and paths that escape /admin', () => {
    for (const bad of ['/admin/login/', '/admin/login#x', '/admin/login?next=/admin', '/admin/reset-password/', '/administrator', '/admin/../setup', '/admin/%2e%2e/setup', '/admin/./settings', '/admin//settings', '/admin/settings\n']) {
      expect(safeReturnPath(bad), bad).toBeNull();
    }
    expect(safeReturnPath('/admin')).toBe('/admin');
    expect(safeReturnPath('/admin/settings?tab=a#top')).toBe('/admin/settings?tab=a#top');
  });
  it('a signed-in visit to the login page goes to the remembered address, and sign-out forgets it', () => {
    const src = readFileSync(new URL('../../src/admin/AdminApp.tsx', import.meta.url), 'utf8');
    expect(src).toContain("navigate(takeReturnPath() ?? '/admin')");
    expect(src).not.toContain("navigate('/admin');\n          }");
    // Sign-out clears any remembered address so the next user is not sent there.
    const logout = src.slice(src.indexOf('const handleLogout'), src.indexOf('const saveTimer'));
    expect(logout).toContain('takeReturnPath()');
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
