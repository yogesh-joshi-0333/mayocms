import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ColorPalette } from './ColorPalette';
import { AdminViewPicker } from './AdminViewPicker';
import { CommandPalette } from './CommandPalette';
import { NotificationBell } from './NotificationBell';
import { ADMIN_PRESETS } from '../ui';
import { helpUrlFor } from '../help-links';
import { roleLabel } from '../plain-labels';
import { postTypeIcon } from '../post-type-icons';
import {
  LayoutDashboard,
  Home,
  ChevronLeft,
  Palette,
  Users,
  Layers,
  Image as ImageIcon,
  ClipboardList,
  CreditCard,
  Plug,
  Paintbrush,
  MessageSquare,
  FolderTree,
  Tag,
  Menu as MenuIcon,
  Wrench,
  ArrowUpCircle,
  Store,
  Webhook as WebhookIcon,
  ArrowRightLeft,
  Route as RouteIcon,
  LogOut,
  Menu,
  Palette as PaletteIcon,
  X,
  ExternalLink,
  ChevronRight,
  SlidersHorizontal,
  Database,
  Table2,
  Sparkles,
  ScrollText,
  Bot,
  LayoutTemplate,
  UserCog,
  Search,
} from 'lucide-react';
import { canWriteContent, type AdminUser, type CustomPostType, type SiteBrandingSettings } from '../types';
import type { AccessibleModel } from '../views/model-types';
import { adminMenuId, parseHiddenAdminMenus } from '../../shared/white-label';

/** Admin menus and pages from active plugins (GET /api/v1/plugins/admin-pages). */
export interface PluginAdminData {
  menus: Array<{ slug: string; id: string; label: string; icon: string | null; position: number; items: Array<{ id: string; label: string; path: string }> }>;
  pages: Record<string, import('../views/PluginPageView').PluginPage>;
}

interface AdminLayoutProps {
  user: AdminUser;
  settings: SiteBrandingSettings;
  postTypes: CustomPostType[];
  /** Model Builder models the user can read. */
  models?: AccessibleModel[];
  /** Sidebar sections added by plugins. */
  pluginMenus?: PluginAdminData['menus'];
  /** Top bar title for screens the layout does not know (plugin pages). */
  pageTitleOverride?: string;
  currentPath: string;
  onNavigate: (path: string) => void;
  onLogout: () => Promise<void>;
  /** Live-changes and saves the admin colour (palette button, settings managers only). */
  onAdminColorChange?: (value: string) => void;
  children: ReactNode;
}

export interface NavItem {
  path: string;
  label: string;
  icon: typeof LayoutDashboard;
  requiredPermission?: string;
  /** Page heading when it differs from the menu label. */
  title?: string;
  /** For developers: shown under the folded "Advanced" group of the menu (U26). */
  advanced?: boolean;
}

/** Whether the menu shows this item to someone with this role and these permissions. */
/** Models listed under "Data": not the ones a plugin links from its own menu, and not a plugin's helper tables. */
export function dataMenuModels<T extends { slug: string; file?: string }>(models: T[], pluginLinked: Set<string>): T[] {
  return models.filter((m) => !pluginLinked.has(`/admin/data/${m.slug}`) && !m.file?.startsWith('plugin:'));
}

export function isNavItemVisible(
  item: NavItem,
  user: { role: string; permissions: string[] },
  hiddenAdminMenus: string = ''
): boolean {
  if (user.role !== 'super-admin' && parseHiddenAdminMenus(hiddenAdminMenus).includes(adminMenuId(item.path))) return false;
  return !item.requiredPermission || (user.role === 'super-admin' || user.permissions.includes(item.requiredPermission));
}

export const SYSTEM_NAV_ITEMS: NavItem[] = [
  { path: '/admin/taxonomies/category', label: 'Categories', icon: FolderTree, requiredPermission: 'posts:create' },
  { path: '/admin/taxonomies/post_tag', label: 'Tags', icon: Tag, requiredPermission: 'posts:create' },
  { path: '/admin/media', label: 'Media', icon: ImageIcon, title: 'Media Library', requiredPermission: 'media:read' },
  { path: '/admin/comments', label: 'Comments', icon: MessageSquare, requiredPermission: 'comments:moderate' },
  { path: '/admin/forms', label: 'Forms', icon: ClipboardList, title: 'Form Builder', requiredPermission: 'forms:manage' },
  { path: '/admin/themes', label: 'Themes', icon: Paintbrush, requiredPermission: 'settings:manage' },
  { path: '/admin/theme-builder', label: 'Theme Builder', icon: LayoutTemplate, requiredPermission: 'settings:manage' },
  { path: '/admin/customise', label: 'Customise', icon: SlidersHorizontal, requiredPermission: 'settings:manage' },
  { path: '/admin/menus', label: 'Menus', icon: MenuIcon, requiredPermission: 'settings:manage' },
  { path: '/admin/widgets', label: 'Widgets', icon: LayoutTemplate, requiredPermission: 'settings:manage' },
  { path: '/admin/redirects', label: 'Redirects', icon: ArrowRightLeft, requiredPermission: 'settings:manage' },
  { path: '/admin/routes', label: 'Routes', icon: RouteIcon, requiredPermission: 'settings:manage', advanced: true },
  { path: '/admin/plugins', label: 'Plugins', icon: Plug, requiredPermission: 'plugins:manage' },
  { path: '/admin/marketplace', label: 'Marketplace', icon: Store, requiredPermission: 'plugins:manage' },
  { path: '/admin/webhooks', label: 'Webhooks', icon: WebhookIcon, requiredPermission: 'settings:manage', advanced: true },
  { path: '/admin/payments', label: 'Payments', icon: CreditCard, requiredPermission: 'payments:manage' },
  { path: '/admin/users', label: 'Users', icon: Users, title: 'Users & Roles', requiredPermission: 'users:manage' },
  { path: '/admin/audit', label: 'Audit log', icon: ScrollText, requiredPermission: 'audit:read', advanced: true },
  // Every signed-in user manages their own sign-in security here (scan B21).
  { path: '/admin/account', label: 'My account', icon: UserCog },
  { path: '/admin/tools', label: 'Tools', icon: Wrench, requiredPermission: 'settings:manage' },
  // Only a super-admin holds this permission: updating installs software and can replace the database.
  { path: '/admin/updates', label: 'Updates', icon: ArrowUpCircle, requiredPermission: 'system:update' },
  { path: '/admin/schema', label: 'Post Types & Fields', icon: Layers, requiredPermission: 'schema:manage', advanced: true },
  { path: '/admin/models', label: 'Models', icon: Database, requiredPermission: 'schema:manage', advanced: true },
  { path: '/admin/ai/assistant', label: 'AI Assistant', icon: Bot, requiredPermission: 'posts:publish', advanced: true },
  { path: '/admin/ai/proposals', label: 'AI Proposals', icon: Sparkles, requiredPermission: 'settings:manage', advanced: true },
  { path: '/admin/ai/settings', label: 'AI Policy & Log', icon: ScrollText, requiredPermission: 'settings:manage', advanced: true },
  {
    path: '/admin/settings',
    label: 'Settings',
    icon: Palette,
    requiredPermission: 'settings:manage',
  },
];

/** Heading for each fixed admin page; derived from the menu so the two cannot drift. */
export function adminPageTitle(path: string): string | undefined {
  if (path === '/admin') return 'Dashboard';
  const item = SYSTEM_NAV_ITEMS.find((i) => i.path === path);
  return item ? item.title ?? item.label : undefined;
}

export function AdminLayout({
  user,
  settings,
  postTypes,
  models = [],
  pluginMenus = [],
  pageTitleOverride,
  currentPath,
  onNavigate,
  onLogout,
  onAdminColorChange,
  children,
}: AdminLayoutProps) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!paletteOpen) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !paletteRef.current?.contains(e.target as Node)) setPaletteOpen(false);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, [paletteOpen]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const openSidebarRef = useRef<HTMLButtonElement>(null);
  const closeSidebarRef = useRef<HTMLButtonElement>(null);
  const sidebarWasOpen = useRef(false);
  useEffect(() => {
    // Focus follows the mobile drawer: into it on open, back to its button on close
    // (only when focus was inside, so a mouse click on the overlay is not overridden).
    if (sidebarOpen) closeSidebarRef.current?.focus();
    else if (sidebarWasOpen.current && sidebarRef.current?.contains(document.activeElement)) openSidebarRef.current?.focus();
    sidebarWasOpen.current = sidebarOpen;
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [sidebarOpen]);
  const [searchOpen, setSearchOpen] = useState(false);
  const shortcutLabel = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

  const hasPermission = (perm?: string): boolean => {
    if (!perm) return true;
    return user.role === 'super-admin' || user.permissions.includes(perm);
  };

  // Models a plugin menu already links to are listed there, not again under Data.
  const pluginLinked = new Set(pluginMenus.flatMap((m) => m.items.map((i) => i.path)));
  const dataModels = dataMenuModels(models, pluginLinked);
  const visibleSystemNav = SYSTEM_NAV_ITEMS.filter((item) => isNavItemVisible(item, user, settings.hiddenAdminMenus ?? ''));
  const everydayNav = visibleSystemNav.filter((item) => !item.advanced);
  const advancedNav = visibleSystemNav.filter((item) => item.advanced);
  const matchedPostType = postTypes.find((t) => `/admin/content/${t.slug}` === currentPath);
  const matchedModel = models.find((m) => `/admin/data/${m.slug}` === currentPath);
  const pageTitle = pageTitleOverride ?? (matchedPostType
    ? matchedPostType.pluralName
    : matchedModel?.label ?? adminPageTitle(currentPath) ?? 'Dashboard');

  const helpHref = helpUrlFor(currentPath, settings.helpUrl);

  // Each screen has its own tab title, so tabs, history and screen readers can tell them apart.
  useEffect(() => {
    document.title = `${pageTitle} — ${settings.brandName} Admin`;
  }, [pageTitle, settings.brandName]);

  // The menu is longer than most windows: keep the current item in view.
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [currentPath]);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('mayo.sidebar') === 'collapsed';
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem('mayo.sidebar', c ? 'open' : 'collapsed');
      } catch {
        // Preference just isn't remembered.
      }
      return !c;
    });
  };
  // Collapsing applies to the desktop sidebar only; the mobile drawer always shows labels.
  const hideLabels = collapsed && !sidebarOpen;
  const labelCls = hideLabels ? 'lg:sr-only' : '';

  const navButton = (path: string, label: string, Icon: typeof LayoutDashboard) => {
    const isActive = currentPath === path || (path !== '/admin' && currentPath.startsWith(`${path}/`));
    return (
      <button
        key={path}
        type="button"
        title={hideLabels ? label : undefined}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => {
          onNavigate(path);
          setSidebarOpen(false);
        }}
        className={`w-full flex items-center gap-3 px-3.5 py-2 rounded text-[15px] font-medium transition-colors ${
          hideLabels ? 'lg:justify-center lg:px-0' : ''
        } ${isActive ? 'nav-active' : 'text-slate-200 hover:text-slate-50 hover:bg-white/10'}`}
      >
        <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
        <span className={`truncate ${labelCls}`}>{label}</span>
      </button>
    );
  };

  return (
    <div className="min-h-dvh flex text-slate-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-md focus:bg-blue-600 focus:text-white"
      >
        Skip to main content
      </a>
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-30 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        ref={sidebarRef}
        className={`fixed lg:sticky lg:top-0 lg:h-dvh inset-y-0 left-0 z-40 ${hideLabels ? 'w-[min(16rem,85vw)] lg:w-20' : 'w-[min(16rem,85vw)] lg:w-64'} admin-dark glass-dark lg:rounded-r-[28px] flex flex-col transition-[transform,visibility] duration-200 ${
          // Closed below lg it is also invisible, so keyboard and screen reader users
          // cannot tab through the off-canvas nav; the visibility delay keeps the slide-out visible.
          sidebarOpen ? 'translate-x-0' : '-translate-x-full max-lg:invisible max-lg:[transition-delay:0ms,200ms] max-lg:!shadow-none lg:translate-x-0'
        }`}
      >
        <div className={`h-20 px-4 flex items-center gap-2 ${hideLabels ? 'lg:flex-col lg:justify-center lg:h-28' : 'justify-between'}`}>
          <button
            type="button"
            onClick={() => {
              onNavigate('/admin');
              setSidebarOpen(false);
            }}
            className="flex items-center gap-3 text-left min-w-0"
          >
            {settings.logoUrl ? (
              <img src={settings.logoUrl} alt="" className="w-10 h-10 rounded object-cover" />
            ) : (
              <span aria-hidden="true" className="w-10 h-10 rounded nav-active flex items-center justify-center font-bold text-sm shrink-0">
                {settings.brandName.slice(0, 2).toUpperCase()}
              </span>
            )}
            <span className={`text-base font-bold text-slate-50 truncate ${labelCls}`}>{settings.brandName}</span>
            {/* Name comes from the visible brand text (WCAG 2.5.3 label in name), not an aria-label. */}
            <span className="sr-only"> dashboard</span>
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            className="hidden lg:flex w-8 h-8 items-center justify-center rounded-full text-slate-200 bg-white/10 hover:bg-white/20"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
          >
            <ChevronLeft className={`w-4 h-4 transition-transform duration-200 ${collapsed ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <button
            ref={closeSidebarRef}
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-slate-300 hover:text-slate-50"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <nav ref={navRef} aria-label="Admin" className="flex-1 px-3 pb-3 space-y-4 overflow-y-auto">
          <div className="space-y-1">{navButton('/admin', 'Dashboard', Home)}</div>

          {postTypes.length > 0 && canWriteContent(user) && (
            <div className="space-y-1">
              <p className={`px-3.5 text-sm text-slate-400 ${labelCls}`}>Content</p>
              {postTypes.map((cpt) => navButton(`/admin/content/${cpt.slug}`, cpt.pluralName, postTypeIcon(cpt.icon)))}
            </div>
          )}

          {dataModels.length > 0 && (
            <div className="space-y-1">
              <p className={`px-3.5 text-sm text-slate-400 ${labelCls}`}>Data</p>
              {dataModels.map((m) => navButton(`/admin/data/${m.slug}`, m.label, Table2))}
            </div>
          )}

          {pluginMenus.map((menu) => (
            <div key={`${menu.slug}/${menu.id}`} className="space-y-1">
              <p className={`px-3.5 text-sm text-slate-400 ${labelCls}`}>{menu.label}</p>
              {menu.items.map((item) => navButton(item.path, item.label, postTypeIcon(menu.icon)))}
            </div>
          ))}

          {visibleSystemNav.length > 0 && (
            <div className="space-y-1">
              <p className={`px-3.5 text-sm text-slate-400 ${labelCls}`}>Site</p>
              {everydayNav.map((item) => navButton(item.path, item.label, item.icon))}
            </div>
          )}

          {advancedNav.length > 0 && (
            // Developer tools stay folded until one of them is open.
            <details open={advancedNav.some((item) => item.path === currentPath) || undefined} className="space-y-1">
              <summary className={`px-3.5 text-sm text-slate-400 cursor-pointer ${labelCls}`}>Advanced</summary>
              <div className="space-y-1 pt-1">{advancedNav.map((item) => navButton(item.path, item.label, item.icon))}</div>
            </details>
          )}
        </nav>

        <div className="p-3 mx-3 border-t border-white/15">
          <a
            href="/"
            target="_blank"
            rel="noreferrer"
            title={hideLabels ? 'View public site' : undefined}
            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded text-sm font-medium text-slate-200 hover:text-slate-50 hover:bg-white/10 transition-colors ${hideLabels ? 'lg:justify-center lg:px-0' : ''}`}
          >
            <span className={labelCls}>View Public Site</span>
            <ExternalLink className="w-4 h-4" aria-hidden="true" />
          </a>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar: translucent over the page. */}
        <header aria-label="Admin toolbar" className="sticky top-0 z-20 h-20 px-4 sm:px-8 flex items-center justify-between gap-2 sm:gap-4 bg-white/40 backdrop-blur-md">
          <div className="flex items-center gap-3 min-w-0">
            <button
              ref={openSidebarRef}
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded text-slate-300 hover:text-slate-50 hover:bg-slate-800"
              aria-label="Open sidebar"
              aria-expanded={sidebarOpen}
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-base min-w-0">
              <span className="text-slate-400 hidden sm:inline truncate">{settings.brandName}</span>
              <ChevronRight className="w-4 h-4 text-slate-500 hidden sm:block shrink-0" aria-hidden="true" />
              <span className="font-bold text-slate-100 truncate">{pageTitle}</span>
            </nav>
            {helpHref ? (
              <a href={helpHref} target="_blank" rel="noopener noreferrer" className="hidden sm:inline text-sm text-slate-400 hover:text-slate-100 underline">
                Help
              </a>
            ) : null}
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label={`Search ${shortcutLabel}: screens, content, users and media`}
              aria-keyshortcuts="Control+K Meta+K"
              className="inline-flex items-center gap-2 rounded-full glass px-3 sm:px-4 py-2 text-sm font-medium text-slate-100"
            >
              <Search className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>{' '}
              <kbd className="hidden md:inline text-xs text-slate-400">{shortcutLabel}</kbd>
            </button>
            <NotificationBell onNavigate={onNavigate} />
            <AdminViewPicker />
            {onAdminColorChange && hasPermission('settings:manage') && (
              <div ref={paletteRef} className="relative">
                <button
                  type="button"
                  onClick={() => setPaletteOpen((o) => !o)}
                  aria-label="Choose the admin colour"
                  aria-expanded={paletteOpen}
                  aria-controls="admin-palette"
                  className="w-10 h-10 rounded-full glass flex items-center justify-center text-slate-100"
                >
                  <PaletteIcon className="w-5 h-5" aria-hidden="true" />
                </button>
                {paletteOpen && (
                  <div id="admin-palette" className="absolute right-0 top-full mt-2 z-40 glass-strong rounded-3xl p-4">
                    <ColorPalette
                      label="Admin colour"
                      value={settings.adminColor ?? '#111113'}
                      presets={ADMIN_PRESETS}
                      allowMix
                      onChange={onAdminColorChange}
                    />
                  </div>
                )}
              </div>
            )}
            <div className="hidden sm:flex items-center gap-2.5 pl-3.5 pr-1.5 py-1.5 rounded-full glass">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" aria-hidden="true" />
              <span className="text-sm font-semibold text-slate-100">{user.displayName}</span>
              <span className="text-xs px-2.5 py-1 rounded-full bg-slate-800 text-slate-200">{roleLabel(user.role)}</span>
            </div>
            <button
              type="button"
              onClick={() => void onLogout()}
              aria-label="Sign Out"
              className="inline-flex items-center gap-2 px-3 sm:px-4 py-2 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 shrink-0"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </header>

        {/* Page Body */}
        <main id="main-content" aria-label="Admin page" tabIndex={-1} className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto focus:outline-none">
          <PluginNotices />
          {/* Keyed by route so each screen plays its entrance once. */}
          <div key={currentPath} className="page-enter">
            {children}
          </div>
        </main>

      </div>
      <CommandPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        user={user}
        navItems={visibleSystemNav}
        postTypes={postTypes}
        models={models}
        pluginMenus={pluginMenus}
        onNavigate={(path) => {
          onNavigate(path);
          setSidebarOpen(false);
        }}
      />
    </div>
  );
}

interface PluginNoticeItem {
  plugin: string;
  id: string;
  text: string;
  tone: 'info' | 'success' | 'warning' | 'error';
}

const NOTICE_TONES: Record<PluginNoticeItem['tone'], string> = {
  info: 'border-sky-500/40 bg-sky-500/10',
  success: 'border-emerald-500/40 bg-emerald-500/10',
  warning: 'border-amber-500/40 bg-amber-500/10',
  error: 'border-red-500/40 bg-red-500/10',
};

/** Text notices from running plugins (ctx.admin.notice); dismissed ones stay hidden for this browser session. */
function PluginNotices() {
  const [items, setItems] = useState<PluginNoticeItem[]>([]);
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(sessionStorage.getItem('mayo.hiddenNotices') ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    const load = () =>
      fetch('/api/v1/plugins/notices')
        .then((r) => (r.ok ? r.json() : null))
        .then((json: { data?: { items?: PluginNoticeItem[] } } | null) => setItems(json?.data?.items ?? []))
        .catch(() => undefined);
    void load();
    window.addEventListener('mayo:plugins-changed', load);
    return () => window.removeEventListener('mayo:plugins-changed', load);
  }, []);
  const keyOf = (n: PluginNoticeItem) => `${n.plugin}/${n.id}`;
  const visible = items.filter((n) => !hidden.has(keyOf(n)));
  if (visible.length === 0) return null;
  const dismiss = (key: string) => {
    const next = new Set(hidden).add(key);
    setHidden(next);
    try {
      sessionStorage.setItem('mayo.hiddenNotices', JSON.stringify([...next]));
    } catch {
      // Not remembered.
    }
  };
  return (
    <div className="space-y-2 mb-4">
      {visible.map((n) => {
        const key = keyOf(n);
        return (
          <div key={key} role={n.tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-3 p-3 rounded border text-sm text-slate-100 ${NOTICE_TONES[n.tone] ?? NOTICE_TONES.info}`}>
            <span className="flex-1">
              <span className="font-semibold">{n.plugin}: </span>
              {n.text}
            </span>
            <button type="button" onClick={() => dismiss(key)} className="text-slate-300 hover:text-slate-50" aria-label={`Dismiss notice from ${n.plugin}`}>
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
