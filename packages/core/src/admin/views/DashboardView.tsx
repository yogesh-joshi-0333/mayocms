import { brandStyle, failureMessage } from '../ui';
import { BetaNotice } from '../BetaNotice';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowUpCircle, FileText, MessageSquare, Palette, Send, ShieldCheck, Users, X } from 'lucide-react';
import { FirstStepsCard } from '../components/FirstStepsCard';
import { SiteKindCard } from '../components/SiteKindCard';
import { fetchSiteHealth, type SiteHealthView } from '../components/SiteHealthCard';
import type { AdminUser, SiteBrandingSettings } from '../types';
import { roleLabel } from '../plain-labels';

interface DashboardStats {
  posts: number;
  pages: number;
  pendingComments: number;
  totalComments: number;
  users: number;
  media: number;
  forms: number;
  emailConfigured?: boolean;
}

interface DashboardWidget {
  plugin: string;
  pluginName: string;
  id: string;
  title: string;
  description: string | null;
  adminPath: string | null;
}

interface DashboardViewProps {
  user: AdminUser;
  settings: SiteBrandingSettings;
  onNavigate: (path: string) => void;
}

function readDismissed(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function DashboardView({ user, settings, onNavigate }: DashboardViewProps) {
  const can = (perm: string): boolean => user.role === 'super-admin' || user.permissions.includes(perm);
  const canManageSite = can('settings:manage');
  const canSeeUsers = can('users:manage');
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [widgets, setWidgets] = useState<DashboardWidget[]>([]);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<{
    current: string;
    latest: string;
    changelogUrl?: string;
    notes?: string;
    canUpdateInPlace: boolean;
    supervised: boolean;
  } | null>(null);
  const [health, setHealth] = useState<SiteHealthView | null>(null);
  const [eolInfo, setEolInfo] = useState<{ current: string; securityUntil: string | null } | null>(null);
  const [lastUpdate, setLastUpdate] = useState<{ status: string; from?: string; to?: string; message?: string } | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/tools/dashboard-stats');
      const json = res.ok ? ((await res.json()) as { success: boolean; data?: DashboardStats }) : null;
      if (json?.success && json.data) {
        setStats(json.data);
        setStatsError(false);
      } else {
        setStatsError(true);
      }
    } catch {
      setStatsError(true);
    }
  }, []);

  useEffect(() => {
    void loadStats();
    void (async () => {
      try {
        const widgetRes = await fetch('/api/v1/plugins/dashboard-widgets');
        if (widgetRes.ok) {
          const widgetJson = (await widgetRes.json()) as { success: boolean; data?: { items: DashboardWidget[] } };
          if (widgetJson.success && widgetJson.data) setWidgets(widgetJson.data.items);
        }
      } catch {
        // Widgets are optional; still run the checks below.
      }

      if (user.role === 'super-admin' || user.permissions.includes('settings:manage')) {
        void fetchSiteHealth().then(setHealth);
        try {
          const updRes = await fetch('/api/v1/tools/update-check');
          if (updRes.ok) {
            const updJson = (await updRes.json()) as {
              success: boolean;
              data?: {
                current: string;
                latest: string | null;
                updateAvailable: boolean;
                changelogUrl?: string;
                notes?: string;
                canUpdateInPlace?: boolean;
                supervised?: boolean;
                support?: { eol: boolean; securityUntil: string | null };
                lastUpdate?: { status: string; from?: string; to?: string; message?: string };
              };
            };
            if (updJson.success && updJson.data?.support?.eol) {
              setEolInfo({ current: updJson.data.current, securityUntil: updJson.data.support.securityUntil });
            }
            if (updJson.success && updJson.data?.lastUpdate && readDismissed(`mayo.dismissedUpdateResult.${updJson.data.lastUpdate.status}.${updJson.data.lastUpdate.to ?? ''}`) !== '1') {
              setLastUpdate(updJson.data.lastUpdate);
            }
            if (updJson.success && updJson.data?.updateAvailable && updJson.data.latest) {
              const dismissedKey = `mayo.dismissedUpdate.${updJson.data.latest}`;
              if (readDismissed(dismissedKey) !== '1') {
                setUpdateInfo({
                  current: updJson.data.current,
                  latest: updJson.data.latest,
                  changelogUrl: updJson.data.changelogUrl,
                  notes: updJson.data.notes,
                  canUpdateInPlace: updJson.data.canUpdateInPlace === true,
                  supervised: updJson.data.supervised === true,
                });
              }
            }
          }
        } catch {
          // Ignore update-check errors on dashboard
        }
      }
    })();
  }, [user.role, user.permissions, loadStats]);

  const handleQuickDraft = async (e: FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim()) return;
    setSavingDraft(true);
    setDraftSaved(false);
    setDraftError(null);
    try {
      const res = await fetch('/api/v1/content/post', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: draftTitle.trim(),
          status: 'draft',
          contentBlocks: draftBody.trim()
            ? [{ type: 'paragraph', content: [{ type: 'text', text: draftBody.trim() }] }]
            : [],
        }),
      });
      if (res.ok) {
        setDraftTitle('');
        setDraftBody('');
        setDraftSaved(true);
      } else {
        setDraftError(await failureMessage(res, 'The draft could not be saved. Please try again, or use Posts → New.'));
      }
    } catch {
      setDraftError('The draft could not be saved. Check your connection and try again.');
    } finally {
      setSavingDraft(false);
    }
  };

  const emailBanner =
    stats?.emailConfigured === false && (user.role === 'super-admin' || user.permissions.includes('settings:manage'));
  // The email banner above already covers the email check; do not say it twice (U26).
  const otherHealthProblems = (health?.checks ?? []).filter((c) => c.status !== 'ok' && !(emailBanner && c.id === 'email'));

  return (
    <div className="space-y-6">
      <BetaNotice dismissible />
      <div className="rounded-3xl glass p-7">
        <h1 className="text-3xl sm:text-4xl font-extrabold text-slate-50">Welcome back, {user.displayName}</h1>
        <p className="text-base text-slate-300 mt-2">
          {can('posts:create') ? 'Managing' : 'Signed in to'} <strong className="text-slate-200">{settings.siteTitle}</strong>
          {settings.siteTagline ? ` — ${settings.siteTagline}` : ''}
        </p>
      </div>
      {eolInfo && (
        <div role="alert" className="rounded-3xl glass p-4 border border-red-500/50 text-sm text-slate-100">
          <span className="font-semibold">Mayo v{eolInfo.current} is end of life.</span>{' '}
          <span className="text-slate-300">
            It no longer gets fixes, including security fixes
            {eolInfo.securityUntil ? ` (security fixes ended ${eolInfo.securityUntil})` : ''}.
            Your site keeps running, but please update to a supported version.
          </span>{' '}
          <button type="button" onClick={() => onNavigate('/admin/updates')} className="text-blue-400 underline hover:text-blue-300">
            Open Updates
          </button>
        </div>
      )}
      {updateInfo && (
        <div className="rounded-3xl glass p-4 border border-blue-500/40 flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <ArrowUpCircle className="w-5 h-5 text-blue-400 shrink-0" />
            <div className="text-sm text-slate-100">
              <span className="font-semibold">Mayo v{updateInfo.latest} is available</span>{' '}
              <span className="text-slate-400">(you are on v{updateInfo.current}).</span>{' '}
              {updateInfo.changelogUrl && (
                <a
                  href={updateInfo.changelogUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-400 underline hover:text-blue-300"
                >
                  View changelog
                </a>
              )}
              {updateInfo.notes && <p className="text-slate-300 mt-1">{updateInfo.notes.split('\n')[0]}</p>}
              <p className="text-slate-400 mt-1">
                {updateInfo.canUpdateInPlace && updateInfo.supervised && user.role === 'super-admin' ? (
                  <>
                    One click does it: Mayo backs up first, restarts by itself, and goes back to this version if the new one does not start.{' '}
                    <button type="button" onClick={() => onNavigate('/admin/updates')} className="text-blue-400 underline hover:text-blue-300">
                      Open Updates
                    </button>
                  </>
                ) : updateInfo.canUpdateInPlace ? (
                  <>
                    On the server run <code className="text-slate-200">mayo update</code>.{' '}
                    {updateInfo.supervised
                      ? 'Mayo backs up first, restarts by itself, and goes back to this version if the new one does not start.'
                      : 'Start Mayo with mayo start so it can restart and go back by itself.'}
                  </>
                ) : (
                  <>Update with <code className="text-slate-200">git pull</code> and rebuild, then restart.</>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Dismiss update banner"
            onClick={() => {
              try {
                window.localStorage.setItem(`mayo.dismissedUpdate.${updateInfo.latest}`, '1');
              } catch {
                // Storage blocked (private mode): the banner just returns next visit.
              }
              setUpdateInfo(null);
            }}
            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {emailBanner && (
        <div role="note" className="rounded-3xl glass p-4 border border-amber-500/40 text-sm text-slate-100">
          <span className="font-semibold">This site cannot send email yet.</span>{' '}
          <span className="text-slate-400">
            Password reset links, user invitations and form notifications are not sent. A Super Admin can set it up under Settings → Email.
          </span>
        </div>
      )}

      {widgets.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {widgets.map((widget) => (
            <div key={`${widget.plugin}/${widget.id}`} className="rounded-3xl glass p-5">
              <p className="text-xs uppercase tracking-wide text-slate-400">{widget.pluginName}</p>
              <h2 className="text-lg font-bold text-slate-50 mt-1">{widget.title}</h2>
              {widget.description && <p className="text-sm text-slate-300 mt-1">{widget.description}</p>}
              {widget.adminPath && (
                <button
                  type="button"
                  onClick={() => onNavigate(widget.adminPath!.startsWith('/admin') ? widget.adminPath! : `/admin${widget.adminPath}`)}
                  className="text-blue-400 underline hover:text-blue-300 text-sm mt-3"
                >
                  Open {widget.pluginName}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <FirstStepsCard onNavigate={onNavigate} />
      {canManageSite && <SiteKindCard onNavigate={onNavigate} />}

      {otherHealthProblems.length > 0 && (
        <div role="note" className="rounded-3xl glass p-4 border border-amber-500/40 flex items-center justify-between gap-4 flex-wrap text-sm text-slate-100">
          <span>
            <span className="font-semibold">Site health: {otherHealthProblems.length} {otherHealthProblems.length === 1 ? 'thing needs' : 'things need'} attention.</span>{' '}
            <span className="text-slate-400">{otherHealthProblems[0]?.message}</span>
          </span>
          <button type="button" onClick={() => onNavigate('/admin/tools?tab=health')} className="text-blue-400 underline hover:text-blue-300">
            Open Tools
          </button>
        </div>
      )}

      {lastUpdate && (lastUpdate.status === 'rolled-back' || lastUpdate.status === 'failed') && (
        <div role="alert" className="rounded-3xl glass p-4 border border-amber-500/40 flex items-center justify-between gap-4 flex-wrap">
          <div className="text-sm text-slate-100">
            <span className="font-semibold">
              {lastUpdate.status === 'rolled-back'
                ? `The update to v${lastUpdate.to ?? '?'} did not work and Mayo went back to v${lastUpdate.from ?? 'the previous version'}.`
                : `The update to v${lastUpdate.to ?? '?'} failed and Mayo could not go back by itself.`}
            </span>{' '}
            <span className="text-slate-400">
              {lastUpdate.status === 'failed' ? 'Run mayo update:status on the server for the saved earlier version.' : (lastUpdate.message ?? 'Your site is running normally.')}
            </span>
          </div>
          <button
            type="button"
            aria-label="Dismiss update result"
            onClick={() => {
              try {
                window.localStorage.setItem(`mayo.dismissedUpdateResult.${lastUpdate.status}.${lastUpdate.to ?? ''}`, '1');
              } catch {
                // Storage blocked: the notice returns next visit.
              }
              setLastUpdate(null);
            }}
            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}


      {statsError && !stats && (
        <div role="alert" className="rounded-3xl glass p-4 border border-amber-500/40 flex items-center justify-between gap-4 flex-wrap text-sm text-slate-100">
          <span>The counts below could not be loaded.</span>
          <button type="button" onClick={() => void loadStats()} className="text-blue-400 underline hover:text-blue-300">
            Try again
          </button>
        </div>
      )}

      {/* At a Glance */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {can('posts:create') && (
        <button
          type="button"
          onClick={() => onNavigate('/admin/content/post')}
          className="text-left rounded-3xl glass p-5"
        >
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <FileText className="w-5 h-5" aria-hidden="true" /> Posts
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{stats?.posts ?? '—'}</p>
          <p className="text-sm text-slate-300 mt-2">Published articles</p>
        </button>
        )}

        {can('posts:create') && (
        <button
          type="button"
          onClick={() => onNavigate('/admin/content/page')}
          className="text-left rounded-3xl glass p-5"
        >
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <FileText className="w-5 h-5" aria-hidden="true" /> Pages
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{stats?.pages ?? '—'}</p>
          <p className="text-sm text-slate-300 mt-2">Static pages</p>
        </button>
        )}

        {can('comments:moderate') && (
        <button
          type="button"
          onClick={() => onNavigate('/admin/comments')}
          className="text-left rounded-3xl glass p-5"
        >
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <MessageSquare className="w-5 h-5" aria-hidden="true" /> Comments
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{stats?.totalComments ?? '—'}</p>
          <p className={`text-sm mt-2 ${(stats?.pendingComments ?? 0) > 0 ? 'text-amber-300 font-semibold' : 'text-slate-300'}`}>
            {(stats?.pendingComments ?? 0) > 0
              ? `${stats?.pendingComments} waiting for approval — review them`
              : 'None waiting for approval'}
          </p>
        </button>
        )}

        {(canSeeUsers || can('media:read')) && (
        <button
          type="button"
          onClick={() => onNavigate(canSeeUsers ? '/admin/users' : '/admin/media')}
          className="text-left rounded-3xl glass p-5"
        >
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <Users className="w-5 h-5" aria-hidden="true" /> {canSeeUsers ? 'Users & Media' : 'Media'}
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{canSeeUsers ? (stats?.users ?? '—') : (stats?.media ?? '—')}</p>
          <p className="text-sm text-slate-300 mt-2">{canSeeUsers ? `${stats?.media ?? 0} media files` : 'files in the library'}</p>
        </button>
        )}
      </div>

      {/* Quick Draft + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {can('posts:create') && (
        <form
          onSubmit={(e) => void handleQuickDraft(e)}
          className="rounded-3xl glass p-6 space-y-4"
        >
          <h2 className="text-2xl font-extrabold text-slate-50">Quick Draft</h2>
          {draftSaved && (
            <p role="status" className="text-sm text-emerald-300">
              Draft saved.{' '}
              <button type="button" onClick={() => onNavigate('/admin/content/post')} className="underline hover:text-emerald-200">
                View it in Posts
              </button>
            </p>
          )}
          {draftError && (
            <p role="alert" className="text-xs text-red-400">{draftError}</p>
          )}
          <input
            type="text"
            required
            aria-label="Quick draft title"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="Title"
            className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <textarea
            rows={3}
            aria-label="Quick draft content"
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            placeholder="What's on your mind?"
            className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={savingDraft}
            className="inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-semibold text-white"
            style={brandStyle(settings.adminColor)}
          >
            <Send className="w-3.5 h-3.5" /> {savingDraft ? 'Saving...' : 'Save Draft'}
          </button>
        </form>
        )}

        <div className="rounded-3xl glass p-6 space-y-3">
          <h2 className="text-2xl font-extrabold text-slate-50">Platform Status</h2>
          <div className="text-sm text-slate-300 space-y-2">
            <p className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              Your role: <strong>{roleLabel(user.role)}</strong>
            </p>
            <p className="flex items-center gap-2">
              <Palette className="w-5 h-5" aria-hidden="true" />
              Admin brand: <strong>{settings.brandName}</strong>
            </p>
          </div>
          {canManageSite && (
          <div className="pt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/admin/themes')}
              className="px-3.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Manage Themes
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/admin/menus')}
              className="px-3.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Edit Menus
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/admin/settings')}
              className="px-3.5 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Site Settings
            </button>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}
