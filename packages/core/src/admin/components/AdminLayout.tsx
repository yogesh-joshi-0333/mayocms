import { brandStyle } from '../../shared/contrast';
import { useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  Palette,
  Users,
  Layers,
  FileText,
  Image as ImageIcon,
  ClipboardList,
  Plug,
  Paintbrush,
  MessageSquare,
  FolderTree,
  Tag,
  Menu as MenuIcon,
  Wrench,
  LogOut,
  Menu,
  X,
  ExternalLink,
  ChevronRight,
  Shield,
} from 'lucide-react';
import type { AdminUser, CustomPostType, SiteBrandingSettings } from '../types';

interface AdminLayoutProps {
  user: AdminUser;
  settings: SiteBrandingSettings;
  postTypes: CustomPostType[];
  currentPath: string;
  onNavigate: (path: string) => void;
  onLogout: () => Promise<void>;
  children: ReactNode;
}

interface NavItem {
  path: string;
  label: string;
  icon: typeof LayoutDashboard;
  requiredPermission?: string;
}

const SYSTEM_NAV_ITEMS: NavItem[] = [
  { path: '/admin/taxonomies/category', label: 'Categories', icon: FolderTree, requiredPermission: 'posts:create' },
  { path: '/admin/taxonomies/post_tag', label: 'Tags', icon: Tag, requiredPermission: 'posts:create' },
  { path: '/admin/media', label: 'Media', icon: ImageIcon, requiredPermission: 'posts:read' },
  { path: '/admin/comments', label: 'Comments', icon: MessageSquare, requiredPermission: 'posts:update' },
  { path: '/admin/forms', label: 'Forms', icon: ClipboardList, requiredPermission: 'posts:read' },
  { path: '/admin/themes', label: 'Themes', icon: Paintbrush, requiredPermission: 'settings:manage' },
  { path: '/admin/menus', label: 'Menus', icon: MenuIcon, requiredPermission: 'settings:manage' },
  { path: '/admin/plugins', label: 'Plugins', icon: Plug, requiredPermission: 'plugins:manage' },
  { path: '/admin/users', label: 'Users', icon: Users, requiredPermission: 'users:manage' },
  { path: '/admin/tools', label: 'Tools', icon: Wrench, requiredPermission: 'settings:manage' },
  { path: '/admin/schema', label: 'Post Types & Fields', icon: Layers, requiredPermission: 'schema:manage' },
  {
    path: '/admin/settings',
    label: 'Settings',
    icon: Palette,
    requiredPermission: 'settings:manage',
  },
];

const BREADCRUMB_LABELS: Record<string, string> = {
  '/admin': 'Dashboard',
  '/admin/taxonomies/category': 'Categories',
  '/admin/taxonomies/post_tag': 'Tags',
  '/admin/media': 'Media Library',
  '/admin/comments': 'Comments',
  '/admin/forms': 'Form Builder',
  '/admin/themes': 'Themes',
  '/admin/menus': 'Menus',
  '/admin/plugins': 'Plugins',
  '/admin/users': 'Users & Roles',
  '/admin/tools': 'Tools',
  '/admin/schema': 'Post Types & Fields',
  '/admin/settings': 'Settings',
};

export function AdminLayout({
  user,
  settings,
  postTypes,
  currentPath,
  onNavigate,
  onLogout,
  children,
}: AdminLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const hasPermission = (perm?: string): boolean => {
    if (!perm) return true;
    return user.role === 'super-admin' || user.permissions.includes(perm);
  };

  const visibleSystemNav = SYSTEM_NAV_ITEMS.filter((item) =>
    hasPermission(item.requiredPermission)
  );
  const matchedPostType = postTypes.find((t) => `/admin/content/${t.slug}` === currentPath);
  const pageTitle = matchedPostType
    ? matchedPostType.pluralName
    : BREADCRUMB_LABELS[currentPath] ?? 'Dashboard';

  return (
    <div className="min-h-screen flex text-slate-100">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky lg:top-0 lg:h-screen inset-y-0 left-0 z-40 w-64 admin-dark glass-dark flex flex-col transition-transform duration-200 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => onNavigate('/admin')}
            className="flex items-center gap-2.5 text-left"
          >
            {settings.logoUrl ? (
              <img
                src={settings.logoUrl}
                alt={settings.brandName}
                className="w-8 h-8 rounded object-cover bg-slate-800"
              />
            ) : (
              <div
                className="w-8 h-8 rounded flex items-center justify-center text-white font-bold text-sm shrink-0"
                style={brandStyle(settings.primaryColor)}
              >
                {settings.brandName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-100 truncate">{settings.brandName}</p>
              <p className="text-[11px] text-slate-400 truncate">Admin Portal</p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-slate-400 hover:text-slate-50"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-4 overflow-y-auto">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => {
                onNavigate('/admin');
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded text-sm font-medium transition-colors ${
                currentPath === '/admin'
                  ? 'text-white'
                  : 'text-slate-400 hover:text-blue-300 hover:bg-slate-800'
              }`}
              style={
                currentPath === '/admin'
                  ? brandStyle(settings.primaryColor)
                  : undefined
              }
            >
              <LayoutDashboard className="w-4 h-4 shrink-0" />
              <span>Dashboard</span>
            </button>
          </div>

          {postTypes.length > 0 && (
            <div className="space-y-1">
              <p className="px-3.5 text-xs font-medium text-slate-400">
                Content
              </p>
              {postTypes.map((cpt) => {
                const path = `/admin/content/${cpt.slug}`;
                const isActive = currentPath === path;
                return (
                  <button
                    key={cpt.id}
                    type="button"
                    onClick={() => {
                      onNavigate(path);
                      setSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded text-sm font-medium transition-colors ${
                      isActive
                        ? 'text-white'
                        : 'text-slate-400 hover:text-blue-300 hover:bg-slate-800'
                    }`}
                    style={
                      isActive
                        ? brandStyle(settings.primaryColor)
                        : undefined
                    }
                  >
                    <FileText className="w-4 h-4 shrink-0" />
                    <span className="truncate">{cpt.pluralName}</span>
                  </button>
                );
              })}
            </div>
          )}

          {visibleSystemNav.length > 0 && (
            <div className="space-y-1">
              <p className="px-3.5 text-xs font-medium text-slate-400">
                Site
              </p>
              {visibleSystemNav.map((item) => {
                const Icon = item.icon;
                const isActive = currentPath === item.path;
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => {
                      onNavigate(item.path);
                      setSidebarOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded text-sm font-medium transition-colors ${
                      isActive
                        ? 'text-white'
                        : 'text-slate-400 hover:text-blue-300 hover:bg-slate-800'
                    }`}
                    style={
                      isActive
                        ? brandStyle(settings.primaryColor)
                        : undefined
                    }
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </nav>

        <div className="p-3 border-t border-slate-800">
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between px-3.5 py-2 rounded text-xs font-medium text-slate-400 hover:text-blue-300 hover:bg-slate-800 transition-colors"
          >
            <span>View Public Site</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navigation Bar */}
        <header className="sticky top-0 z-20 h-16 px-4 sm:px-6 bg-white border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded text-slate-400 hover:text-slate-50 hover:bg-slate-800"
              aria-label="Open sidebar"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-sm">
              <span className="text-slate-400">{settings.brandName}</span>
              <ChevronRight className="w-4 h-4 text-slate-600" />
              <span className="font-semibold text-slate-100">{pageTitle}</span>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded bg-slate-950 border border-slate-800">
              <Shield className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-xs font-medium text-slate-200">{user.displayName}</span>
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                {user.role}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium text-slate-300 hover:text-slate-50 hover:bg-slate-800 border border-slate-700/70 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </header>

        {/* Page Body */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {/* Keyed by route so each screen plays its entrance once. */}
          <div key={currentPath} className="page-enter">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
