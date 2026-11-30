import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AdminLayout } from './components/AdminLayout';
import { LoginView } from './views/LoginView';
import { ResetPasswordView } from './views/ResetPasswordView';
import { DashboardView } from './views/DashboardView';
import { SettingsView } from './views/SettingsView';
import { UsersView } from './views/UsersView';
import { SchemaBuilderView } from './views/SchemaBuilderView';
import { ContentListView } from './views/ContentListView';
import { MediaLibraryView } from './views/MediaLibraryView';
import { PostEditorView } from './views/PostEditorView';
import { FormsView } from './views/FormsView';
import { PluginsView } from './views/PluginsView';
import { ThemesView } from './views/ThemesView';
import { TaxonomiesView } from './views/TaxonomiesView';
import { CommentsView } from './views/CommentsView';
import { MenusView } from './views/MenusView';
import { ToolsView } from './views/ToolsView';
import type { AdminUser, CustomPostType, SiteBrandingSettings } from './types';

// Admin pages that work without signing in.
const PUBLIC_ADMIN_PATHS = new Set(['/admin/login', '/admin/reset-password']);

const DEFAULT_SETTINGS: SiteBrandingSettings = {
  siteTitle: 'mayo',
  siteTagline: '',
  brandName: 'mayo',
  primaryColor: '#3b82f6',
  logoUrl: '',
};

export function AdminApp() {
  const [currentPath, setCurrentPath] = useState<string>(() => window.location.pathname);
  const [user, setUser] = useState<AdminUser | null>(null);
  const [settings, setSettings] = useState<SiteBrandingSettings>(DEFAULT_SETTINGS);
  const [postTypes, setPostTypes] = useState<CustomPostType[]>([]);
  const [booting, setBooting] = useState(true);

  const loadPostTypes = useCallback(async () => {
    const res = await fetch('/api/v1/schema/post-types');
    if (res.ok) {
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: CustomPostType[] };
      };
      if (json.success && json.data) {
        setPostTypes(json.data.items);
      }
    }
  }, []);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setCurrentPath(path);
  }, []);

  useEffect(() => {
    const onPopState = () => setCurrentPath(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const bootstrap = useCallback(async () => {
    setBooting(true);
    try {
      const [settingsRes, meRes] = await Promise.all([
        fetch('/api/v1/settings'),
        fetch('/api/v1/auth/me'),
      ]);

      if (settingsRes.ok) {
        const settingsJson = (await settingsRes.json()) as {
          success: boolean;
          data?: SiteBrandingSettings;
        };
        if (settingsJson.success && settingsJson.data) {
          setSettings(settingsJson.data);
          document.title = `${settingsJson.data.brandName} — Admin`;
        }
      }

      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          success: boolean;
          data?: { user: AdminUser };
        };
        if (meJson.success && meJson.data) {
          setUser(meJson.data.user);
          await loadPostTypes();
          if (window.location.pathname === '/admin/login') {
            navigate('/admin');
          }
        }
      } else {
        setUser(null);
        if (!PUBLIC_ADMIN_PATHS.has(window.location.pathname)) {
          navigate('/admin/login');
        }
      }
    } finally {
      setBooting(false);
    }
  }, [navigate]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleLoginSuccess = async (loggedInUser: AdminUser) => {
    setUser(loggedInUser);
    await loadPostTypes();
    navigate('/admin');
  };

  const handleLogout = async () => {
    await fetch('/api/v1/auth/logout', { method: 'POST' });
    setUser(null);
    navigate('/admin/login');
  };

  const handleSettingsUpdated = (next: SiteBrandingSettings) => {
    setSettings(next);
    document.title = `${next.brandName} — Admin`;
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400">
        <Loader2 className="w-7 h-7 animate-spin text-blue-500" />
      </div>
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
  const activePostType = contentSlug
    ? postTypes.find((t) => t.slug === contentSlug) ?? null
    : null;

  return (
    <AdminLayout
      user={user}
      settings={settings}
      postTypes={postTypes}
      currentPath={contentSlug ? `/admin/content/${contentSlug}` : currentPath}
      onNavigate={navigate}
      onLogout={handleLogout}
    >
      {currentPath === '/admin/settings' ? (
        <SettingsView settings={settings} onSettingsUpdated={handleSettingsUpdated} />
      ) : currentPath === '/admin/users' ? (
        <UsersView currentUser={user} settings={settings} />
      ) : currentPath === '/admin/media' ? (
        <MediaLibraryView settings={settings} />
      ) : currentPath === '/admin/forms' ? (
        <FormsView settings={settings} />
      ) : currentPath === '/admin/plugins' ? (
        <PluginsView settings={settings} />
      ) : currentPath === '/admin/themes' ? (
        <ThemesView settings={settings} />
      ) : currentPath === '/admin/taxonomies/category' ? (
        <TaxonomiesView taxonomySlug="category" settings={settings} />
      ) : currentPath === '/admin/taxonomies/post_tag' ? (
        <TaxonomiesView taxonomySlug="post_tag" settings={settings} />
      ) : currentPath === '/admin/comments' ? (
        <CommentsView />
      ) : currentPath === '/admin/menus' ? (
        <MenusView settings={settings} />
      ) : currentPath === '/admin/tools' ? (
        <ToolsView settings={settings} />
      ) : currentPath === '/admin/schema' ? (
        <SchemaBuilderView
          postTypes={postTypes}
          settings={settings}
          onSchemaChanged={loadPostTypes}
        />
      ) : activePostType && (isNewPost || editPostId) ? (
        <PostEditorView
          key={`${activePostType.slug}-${editPostId ?? 'new'}`}
          postType={activePostType}
          postId={editPostId}
          settings={settings}
          onBack={() => navigate(`/admin/content/${activePostType.slug}`)}
        />
      ) : activePostType ? (
        <ContentListView
          key={activePostType.slug}
          postType={activePostType}
          settings={settings}
          onCreateNew={() => navigate(`/admin/content/${activePostType.slug}/new`)}
          onEditItem={(postId) => navigate(`/admin/content/${activePostType.slug}/edit/${postId}`)}
        />
      ) : (
        <DashboardView user={user} settings={settings} onNavigate={navigate} />
      )}
    </AdminLayout>
  );
}
