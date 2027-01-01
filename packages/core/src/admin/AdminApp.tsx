import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AdminLayout, PluginAdminData } from './components/AdminLayout';
import { LoginView } from './views/LoginView';
import { ResetPasswordView } from './views/ResetPasswordView';
import type { AdminUser, CustomPostType, SiteBrandingSettings } from './types';
import type { AccessibleModel } from './views/model-types';

import { setDialogAccent } from './components/Dialog';
import { VisualDesignPage } from './views/VisualDesignPage';
import { ThemeBuilderView } from './views/ThemeBuilderView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { allowBackNavigation, confirmLeave } from './editor/unsaved-guard';
import { dropAllDrafts } from './editor/local-draft';
import { resolveAdminRoute, rememberReturnPath, takeReturnPath, normalizeAdminPath, shellLoadError } from './route-access';
import { NotFoundView, AccessDeniedView } from './views/RouteErrorViews';
import { LoadErrorState } from './components/EmptyState';
import { setAdminDates } from './admin-dates';

// Signed-in screens load on demand, so the editor and other heavy views don't slow the first load.
const DashboardView = lazy(() => import('./views/DashboardView').then((m) => ({ default: m.DashboardView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const AuditLogView = lazy(() => import('./views/AuditLogView').then((m) => ({ default: m.AuditLogView })));
const UsersView = lazy(() => import('./views/UsersView').then((m) => ({ default: m.UsersView })));
const AccountSecurityView = lazy(() => import('./views/AccountSecurityView').then((m) => ({ default: m.AccountSecurityView })));
const SchemaBuilderView = lazy(() => import('./views/SchemaBuilderView').then((m) => ({ default: m.SchemaBuilderView })));
const ContentListView = lazy(() => import('./views/ContentListView').then((m) => ({ default: m.ContentListView })));
const MediaLibraryView = lazy(() => import('./views/MediaLibraryView').then((m) => ({ default: m.MediaLibraryView })));
const PostEditorView = lazy(() => import('./views/PostEditorView').then((m) => ({ default: m.PostEditorView })));
const FormsView = lazy(() => import('./views/FormsView').then((m) => ({ default: m.FormsView })));
const PluginsView = lazy(() => import('./views/PluginsView').then((m) => ({ default: m.PluginsView })));
const ThemesView = lazy(() => import('./views/ThemesView').then((m) => ({ default: m.ThemesView })));
const TaxonomiesView = lazy(() => import('./views/TaxonomiesView').then((m) => ({ default: m.TaxonomiesView })));
const CommentsView = lazy(() => import('./views/CommentsView').then((m) => ({ default: m.CommentsView })));
const CustomiseView = lazy(() => import('./views/CustomiseView').then((m) => ({ default: m.CustomiseView })));
const MenusView = lazy(() => import('./views/MenusView').then((m) => ({ default: m.MenusView })));
const WidgetsView = lazy(() => import('./views/WidgetsView').then((m) => ({ default: m.WidgetsView })));
const UpdatesView = lazy(() => import('./views/UpdatesView').then((m) => ({ default: m.UpdatesView })));
const ToolsView = lazy(() => import('./views/ToolsView').then((m) => ({ default: m.ToolsView })));
const WebhooksView = lazy(() => import('./views/WebhooksView').then((m) => ({ default: m.WebhooksView })));
const RoutesView = lazy(() => import('./views/RoutesView').then((m) => ({ default: m.RoutesView })));
const RedirectsView = lazy(() => import('./views/RedirectsView').then((m) => ({ default: m.RedirectsView })));
const ModelsView = lazy(() => import('./views/ModelsView').then((m) => ({ default: m.ModelsView })));
const ModelRecordsView = lazy(() => import('./views/ModelRecordsView').then((m) => ({ default: m.ModelRecordsView })));
const AiProposalsView = lazy(() => import('./views/AiProposalsView').then((m) => ({ default: m.AiProposalsView })));
const AiAssistantView = lazy(() => import('./views/AiAssistantView').then((m) => ({ default: m.AiAssistantView })));
const AiSettingsView = lazy(() => import('./views/AiSettingsView').then((m) => ({ default: m.AiSettingsView })));
const PaymentsView = lazy(() => import('./views/PaymentsView').then((m) => ({ default: m.PaymentsView })));
const PluginPageView = lazy(() => import('./views/PluginPageView').then((m) => ({ default: m.PluginPageView })));
const MarketplaceView = lazy(() => import('./views/MarketplaceView').then((m) => ({ default: m.MarketplaceView })));

// Admin pages that work without signing in.
const PUBLIC_ADMIN_PATHS = new Set(['/admin/login', '/admin/reset-password']);

const DEFAULT_SETTINGS: SiteBrandingSettings = {
  siteTitle: 'mayo',
  siteTagline: '',
  brandName: 'mayo',
  primaryColor: '#2563eb',
  adminColor: '#111113',
  logoUrl: '',
  faviconUrl: '',
  footerText: '',
  fontFamily: 'system',
};

/** Drain an unread response body: Chromium keeps the fetch (and its connection) pending until the body is read. */
async function drain(res: Response): Promise<void> {
  await res.text().catch(() => undefined);
}

export function AdminApp() {
  const [currentPath, setCurrentPath] = useState<string>(() => normalizeAdminPath(window.location.pathname));
  // The query string of the current address (palette links carry ?search= to list screens).
  const [currentSearch, setCurrentSearch] = useState<string>(() => window.location.search);
  const [user, setUser] = useState<AdminUser | null>(null);
  const [settings, setSettings] = useState<SiteBrandingSettings>(DEFAULT_SETTINGS);
  setDialogAccent(settings.adminColor);
  setAdminDates(settings);
  const [postTypes, setPostTypes] = useState<CustomPostType[]>([]);
  const [models, setModels] = useState<AccessibleModel[]>([]);
  const [pluginAdmin, setPluginAdmin] = useState<PluginAdminData>({ menus: [], pages: {} });
  const [booting, setBooting] = useState(true);
  /** The settings or the account did not arrive. Going on with the default settings would let a Save overwrite the real ones. */
  const [bootFailed, setBootFailed] = useState(false);
  /** Set while the sign-in handler itself is navigating, so the login-page redirect below stays out of its way. */
  const justLoggedIn = useRef(false);

  /** Shell data that did not arrive: dependent screens offer a retry instead of "Page not found". */
  const [typesFailed, setTypesFailed] = useState(false);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [pluginFailed, setPluginFailed] = useState(false);

  const loadPostTypes = useCallback(async () => {
    // Each part loads on its own: one failed answer must not empty the others.
    const get = async <T,>(url: string): Promise<{ data?: T; failed?: boolean }> => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          await drain(res);
          return { failed: res.status >= 500 };
        }
        return { data: ((await res.json()) as { data?: T }).data };
      } catch {
        return { failed: true };
      }
    };
    const types = await get<{ items: CustomPostType[] }>('/api/v1/schema/post-types');
    if (types.data) setPostTypes(types.data.items);
    setTypesFailed(types.failed === true);
    // Model Builder models this user can read (sidebar "Data" section).
    const readable = await get<{ items: AccessibleModel[] }>('/api/v1/models');
    if (readable.data) setModels(readable.data.items);
    setModelsFailed(readable.failed === true);
    // Admin menus and pages declared by active plugins (only those this user may open).
    const pages = await get<PluginAdminData>('/api/v1/plugins/admin-pages');
    if (pages.data) setPluginAdmin(pages.data);
    setPluginFailed(pages.failed === true);
  }, []);

  // PluginsView announces activations and deletions: plugin menus and models may have changed.
  useEffect(() => {
    const reload = () => void loadPostTypes();
    window.addEventListener('mayo:plugins-changed', reload);
    return () => window.removeEventListener('mayo:plugins-changed', reload);
  }, [loadPostTypes]);

  const navigate = useCallback((path: string) => {
    void (async () => {
      const here = window.location.pathname + window.location.search;
      // Unsaved editor changes: ask first (a dialog, so this waits for the answer).
      if (here !== path && !(await confirmLeave())) return;
      if (here !== path) {
        window.history.pushState({}, '', path);
        window.dispatchEvent(new Event('mayo:navigated'));
      }
      // Screens match on the pathname; the query string is kept for list screens (?search=).
      const hashAt = path.indexOf('#');
      const bare = hashAt === -1 ? path : path.slice(0, hashAt);
      const queryAt = bare.indexOf('?');
      setCurrentPath(normalizeAdminPath(queryAt === -1 ? bare : bare.slice(0, queryAt)));
      setCurrentSearch(queryAt === -1 ? '' : bare.slice(queryAt));
    })();
  }, []);

  useEffect(() => {
    let shown = window.location.pathname + window.location.search;
    const onPopState = () => {
      const target = normalizeAdminPath(window.location.pathname);
      const back = shown;
      // Unsaved editor changes: ask before the Back button leaves the page, and put the address back when refused.
      void allowBackNavigation(() => window.history.pushState({}, '', back)).then((ok) => {
        if (!ok) return;
        shown = window.location.pathname + window.location.search;
        setCurrentPath(target);
        setCurrentSearch(window.location.search);
      });
    };
    const onPush = () => { shown = window.location.pathname + window.location.search; };
    window.addEventListener('mayo:navigated', onPush);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('mayo:navigated', onPush);
    };
  }, []);

  // Signed out, the API returns only the public settings; reload after sign-in to get the rest.
  const loadSettings = useCallback(async (settingsRes?: Response) => {
    const res = settingsRes ?? (await fetch('/api/v1/settings'));
    if (!res.ok) { await drain(res); throw new Error(`The settings did not load (${res.status}).`); }
    const settingsJson = (await res.json()) as {
      success: boolean;
      data?: SiteBrandingSettings;
    };
    if (settingsJson.success && settingsJson.data) {
      setSettings(settingsJson.data);
      document.title = `${settingsJson.data.brandName} — Admin`;
    }
  }, []);

  const bootstrap = useCallback(async () => {
    justLoggedIn.current = false;
    setBooting(true);
    setBootFailed(false);
    try {
      const [settingsRes, meRes] = await Promise.all([
        fetch('/api/v1/settings'),
        fetch('/api/v1/auth/me'),
      ]);

      await loadSettings(settingsRes);

      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          success: boolean;
          data?: { user: AdminUser };
        };
        if (meJson.success && meJson.data) {
          setUser(meJson.data.user);
          await loadPostTypes();
        }
      } else {
        await drain(meRes);
        if (meRes.status >= 500) throw new Error(`The account did not load (${meRes.status}).`);
        setUser(null);
        if (!PUBLIC_ADMIN_PATHS.has(normalizeAdminPath(window.location.pathname))) {
          rememberReturnPath(normalizeAdminPath(window.location.pathname) + window.location.search);
          navigate('/admin/login');
        }
      }
    } catch {
      setBootFailed(true);
    } finally {
      setBooting(false);
    }
  }, [navigate, loadSettings]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Already signed in but on the login page (a reload, or Back after signing in):
  // go to the remembered address instead of showing the sign-in form again.
  useEffect(() => {
    if (currentPath !== '/admin/login') {
      justLoggedIn.current = false;
      return;
    }
    if (user && !booting && !justLoggedIn.current) navigate(takeReturnPath() ?? '/admin');
  }, [user, currentPath, booting, navigate]);

  const handleLoginSuccess = async (loggedInUser: AdminUser) => {
    justLoggedIn.current = true;
    setUser(loggedInUser);
    await Promise.all([loadSettings().catch(() => setBootFailed(true)), loadPostTypes()]);
    navigate(takeReturnPath() ?? '/admin');
  };

  const handleLogout = async () => {
    await drain(await fetch('/api/v1/auth/logout', { method: 'POST' }));
    dropAllDrafts();
    takeReturnPath(); // Forget any remembered address: the next user starts at the dashboard.
    setUser(null);
    navigate('/admin/login');
  };

  // Palette button: show the colour at once, save shortly after the user stops changing it.
  const saveTimer = useRef<number | undefined>(undefined);
  const handleAdminColorChange = (adminColor: string) => {
    setSettings((prev) => ({ ...prev, adminColor }));
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      // Send only the colour: the rest of `settings` may be the public copy loaded before sign-in.
      void fetch('/api/v1/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminColor }),
      });
    }, 600);
  };

  const handleSettingsUpdated = (next: SiteBrandingSettings) => {
    setSettings(next);
  };

  if (booting) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-slate-400">
        <Loader2 className="w-7 h-7 animate-spin text-blue-500" />
      </div>
    );
  }

  if (bootFailed) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-4">
        <LoadErrorState what="site settings" onRetry={() => void bootstrap()} />
      </main>
    );
  }

  if (currentPath === '/admin/reset-password') {
    return <ResetPasswordView settings={settings} />;
  }

  if (!user || currentPath === '/admin/login') {
    return <LoginView settings={settings} onLoginSuccess={(u) => void handleLoginSuccess(u)} />;
  }

  const contentMatch = currentPath.match(/^\/admin\/content\/([^/]+)(?:\/(new)|\/edit\/([^/]+))?$/);
  const contentSlug = contentMatch?.[1] ?? null;
  const isNewPost = contentMatch?.[2] === 'new';
  const editPostId = contentMatch?.[3];
  const dataMatch = currentPath.match(/^\/admin\/data\/([^/]+)(?:\/(new)|\/edit\/([^/]+))?$/);
  const activeModel = dataMatch ? models.find((m) => m.slug === dataMatch[1]) ?? null : null;
  const pluginMatch = currentPath.match(/^\/admin\/p\/([a-z0-9-]+)\/([a-z0-9_-]+)$/);
  const activePluginPage = pluginMatch ? pluginAdmin.pages[`${pluginMatch[1]}/${pluginMatch[2]}`] ?? null : null;
  const access = resolveAdminRoute(currentPath, {
    user,
    postTypeSlugs: postTypes.map((t) => t.slug),
    modelSlugs: models.map((m) => m.slug),
    pluginPagePaths: Object.keys(pluginAdmin.pages).map((k) => `/admin/p/${k}`),
    pluginTaxonomyPaths: pluginAdmin.menus.flatMap((m) => m.items.map((i) => i.path)),
  });
  // The visual editor runs on its own full-screen tab, without the admin sidebar —
  // but only for users the route guard lets in; others get the denied screen below.
  const visualMatch = currentPath.match(/^\/admin\/visual\/([^/]+)\/([^/]+)$/);
  if (visualMatch && access === 'ok') {
    return <VisualDesignPage postType={visualMatch[1]!} postId={visualMatch[2]!} settings={settings} />;
  }
  const loadError = shellLoadError(currentPath, access, {
    contentTypes: typesFailed && postTypes.length === 0,
    models: modelsFailed && models.length === 0,
    pluginPages: pluginFailed && pluginAdmin.menus.length === 0 && Object.keys(pluginAdmin.pages).length === 0,
  });
  const activePostType = contentSlug
    ? postTypes.find((t) => t.slug === contentSlug) ?? null
    : null;

  return (
    <AdminLayout
      user={user}
      settings={settings}
      postTypes={postTypes}
      models={models}
      pluginMenus={pluginAdmin.menus}
      pageTitleOverride={access === 'forbidden' ? 'Access denied' : loadError ? 'Could not load' : access === 'not-found' ? 'Page not found' : activePluginPage?.title}
      currentPath={contentSlug ? `/admin/content/${contentSlug}` : activeModel ? `/admin/data/${activeModel.slug}` : currentPath}
      onNavigate={navigate}
      onLogout={handleLogout}
      onAdminColorChange={handleAdminColorChange}
    >
      <ErrorBoundary key={currentPath}>
      <Suspense
        fallback={
          <div className="flex justify-center py-16">
            <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-label="Loading" />
          </div>
        }
      >
      {access === 'forbidden' ? (
        <AccessDeniedView onNavigate={navigate} />
      ) : loadError ? (
        <LoadErrorState what={loadError} onRetry={() => void loadPostTypes()} />
      ) : access === 'not-found' ? (
        <NotFoundView onNavigate={navigate} />
      ) : currentPath === '/admin/settings' ? (
        <SettingsView key={currentSearch} search={currentSearch} settings={settings} onSettingsUpdated={handleSettingsUpdated} isSuperAdmin={user.role === 'super-admin'} />
      ) : currentPath === '/admin/users' ? (
        <UsersView key={currentSearch} currentUser={user} settings={settings} />
      ) : currentPath === '/admin/audit' ? (
        <AuditLogView settings={settings} />
      ) : currentPath === '/admin/account' ? (
        <AccountSecurityView user={user} settings={settings} />
      ) : currentPath === '/admin/media' ? (
        <MediaLibraryView key={currentSearch} settings={settings} />
      ) : currentPath === '/admin/forms' ? (
        <FormsView settings={settings} />
      ) : currentPath === '/admin/plugins' ? (
        <PluginsView settings={settings} />
      ) : currentPath === '/admin/themes' ? (
        <ThemesView settings={settings} canEditFiles={user.role === 'super-admin'} />
      ) : currentPath === '/admin/taxonomies/category' ? (
        <TaxonomiesView taxonomySlug="category" settings={settings} />
      ) : currentPath === '/admin/taxonomies/post_tag' ? (
        <TaxonomiesView taxonomySlug="post_tag" settings={settings} />
      ) : /^\/admin\/taxonomies\/[a-z][a-z0-9_-]{1,31}$/.test(currentPath) ? (
        // Plugin taxonomies (plugin.json content.taxonomies), linked from the plugin's admin menu.
        <TaxonomiesView
          key={currentPath}
          taxonomySlug={currentPath.split('/')[3]!}
          label={pluginAdmin.menus.flatMap((m) => m.items).find((i) => i.path === currentPath)?.label}
          settings={settings}
        />
      ) : currentPath === '/admin/payments' ? (
        <PaymentsView settings={settings} />
      ) : currentPath === '/admin/comments' ? (
        <CommentsView />
      ) : currentPath === '/admin/theme-builder' ? (
        <ThemeBuilderView settings={settings} postTypes={postTypes} />
      ) : currentPath === '/admin/customise' ? (
        <CustomiseView settings={settings} onSettingsUpdated={handleSettingsUpdated} />
      ) : currentPath === '/admin/menus' ? (
        <MenusView settings={settings} />
      ) : currentPath === '/admin/widgets' ? (
        <WidgetsView settings={settings} />
      ) : currentPath === '/admin/webhooks' ? (
        <WebhooksView settings={settings} />
      ) : currentPath === '/admin/redirects' ? (
        <RedirectsView settings={settings} />
      ) : currentPath === '/admin/routes' ? (
        <RoutesView settings={settings} />
      ) : currentPath === '/admin/marketplace' ? (
        <MarketplaceView settings={settings} />
      ) : currentPath === '/admin/ai/proposals' ? (
        <AiProposalsView settings={settings} />
      ) : currentPath === '/admin/ai/assistant' ? (
        <AiAssistantView settings={settings} onNavigate={navigate} />
      ) : currentPath === '/admin/ai/settings' ? (
        <AiSettingsView settings={settings} />
      ) : currentPath === '/admin/tools' ? (
        <ToolsView key={currentSearch} search={currentSearch} settings={settings} isSuperAdmin={user.role === 'super-admin'} />
      ) : currentPath === '/admin/updates' ? (
        <UpdatesView settings={settings} />
      ) : currentPath === '/admin/schema' ? (
        <SchemaBuilderView
          postTypes={postTypes}
          settings={settings}
          onSchemaChanged={loadPostTypes}
        />
      ) : currentPath === '/admin/models' ? (
        <ModelsView settings={settings} onModelsChanged={() => void loadPostTypes()} onOpenRecords={(slug) => navigate(`/admin/data/${slug}`)} />
      ) : activePluginPage ? (
        <PluginPageView key={`${activePluginPage.slug}/${activePluginPage.id}`} page={activePluginPage} settings={settings} />
      ) : activeModel && dataMatch ? (
        <ModelRecordsView
          key={activeModel.slug}
          model={activeModel}
          settings={settings}
          mode={dataMatch[2] ?? dataMatch[3] ?? 'list'}
          onNavigate={navigate}
        />
      ) : activePostType && (isNewPost || editPostId) ? (
        <PostEditorView
          key={`${activePostType.slug}-${editPostId ?? 'new'}`}
          postType={activePostType}
          postId={editPostId}
          settings={settings}
          canPublish={user.role === 'super-admin' || user.permissions.includes('posts:publish')}
          onBack={() => navigate(`/admin/content/${activePostType.slug}`)}
          onCreated={(id) => navigate(`/admin/content/${activePostType.slug}/edit/${id}`)}
        />
      ) : activePostType ? (
        <ContentListView
          key={activePostType.slug}
          postType={activePostType}
          settings={settings}
          canCreate={user.role === 'super-admin' || user.permissions.includes('posts:create')}
          canEdit={user.role === 'super-admin' || user.permissions.includes('posts:update')}
          canDelete={user.role === 'super-admin' || user.permissions.includes('posts:delete')}
          onCreateNew={() => navigate(`/admin/content/${activePostType.slug}/new`)}
          onEditItem={(postId) => navigate(`/admin/content/${activePostType.slug}/edit/${postId}`)}
        />
      ) : (
        <DashboardView user={user} settings={settings} onNavigate={navigate} />
      )}
      </Suspense>
      </ErrorBoundary>
    </AdminLayout>
  );
}
