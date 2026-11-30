import { brandStyle } from '../../shared/contrast';
import { useEffect, useState, type FormEvent } from 'react';
import { FileText, MessageSquare, Palette, Send, ShieldCheck, Users } from 'lucide-react';
import type { AdminUser, SiteBrandingSettings } from '../types';

interface DashboardStats {
  posts: number;
  pages: number;
  pendingComments: number;
  totalComments: number;
  users: number;
  media: number;
  forms: number;
}

interface DashboardViewProps {
  user: AdminUser;
  settings: SiteBrandingSettings;
  onNavigate: (path: string) => void;
}

export function DashboardView({ user, settings, onNavigate }: DashboardViewProps) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/v1/tools/dashboard-stats');
      if (res.ok) {
        const json = (await res.json()) as { success: boolean; data?: DashboardStats };
        if (json.success && json.data) setStats(json.data);
      }
    })();
  }, []);

  const handleQuickDraft = async (e: FormEvent) => {
    e.preventDefault();
    if (!draftTitle.trim()) return;
    setSavingDraft(true);
    setDraftSaved(false);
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
      }
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <h1 className="text-2xl font-bold text-slate-100">Welcome back, {user.displayName}</h1>
        <p className="text-sm text-slate-400 mt-1">
          Managing <strong className="text-slate-200">{settings.siteTitle}</strong>
          {settings.siteTagline ? ` — ${settings.siteTagline}` : ''}
        </p>
      </div>

      {/* At a Glance */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('/admin/content/post')}
          className="text-left rounded-xl border border-slate-800 hover:border-slate-700 bg-slate-900/60 p-5"
        >
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium uppercase">
            <FileText className="w-4 h-4 text-blue-400" /> Posts
          </div>
          <p className="text-2xl font-bold text-slate-100 mt-2">{stats?.posts ?? '—'}</p>
          <p className="text-xs text-slate-400 mt-1">Published articles</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/admin/content/page')}
          className="text-left rounded-xl border border-slate-800 hover:border-slate-700 bg-slate-900/60 p-5"
        >
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium uppercase">
            <FileText className="w-4 h-4 text-purple-400" /> Pages
          </div>
          <p className="text-2xl font-bold text-slate-100 mt-2">{stats?.pages ?? '—'}</p>
          <p className="text-xs text-slate-400 mt-1">Static pages</p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/admin/comments')}
          className="text-left rounded-xl border border-slate-800 hover:border-slate-700 bg-slate-900/60 p-5"
        >
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium uppercase">
            <MessageSquare className="w-4 h-4 text-amber-400" /> Comments
          </div>
          <p className="text-2xl font-bold text-slate-100 mt-2">{stats?.totalComments ?? '—'}</p>
          <p className="text-xs text-amber-300 mt-1">
            {stats?.pendingComments ?? 0} pending moderation
          </p>
        </button>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium uppercase">
            <Users className="w-4 h-4 text-emerald-400" /> Users & Media
          </div>
          <p className="text-2xl font-bold text-slate-100 mt-2">{stats?.users ?? '—'}</p>
          <p className="text-xs text-slate-400 mt-1">{stats?.media ?? 0} media files</p>
        </div>
      </div>

      {/* Quick Draft + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={(e) => void handleQuickDraft(e)}
          className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4"
        >
          <h2 className="text-base font-bold text-slate-100">Quick Draft</h2>
          {draftSaved && (
            <p className="text-xs text-emerald-400">Draft saved! View it in Posts.</p>
          )}
          <input
            type="text"
            required
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="Title"
            className="w-full px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <textarea
            rows={3}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            placeholder="What's on your mind?"
            className="w-full px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={savingDraft}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white"
            style={brandStyle(settings.primaryColor)}
          >
            <Send className="w-3.5 h-3.5" /> {savingDraft ? 'Saving...' : 'Save Draft'}
          </button>
        </form>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-3">
          <h2 className="text-base font-bold text-slate-100">Platform Status</h2>
          <div className="text-sm text-slate-300 space-y-2">
            <p className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              Role: <strong>{user.role}</strong> ({user.permissions.length} permissions)
            </p>
            <p className="flex items-center gap-2">
              <Palette className="w-4 h-4 text-blue-400" />
              White-label Brand: <strong>{settings.brandName}</strong>
            </p>
          </div>
          <div className="pt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/admin/themes')}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Manage Themes
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/admin/menus')}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Edit Menus
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/admin/settings')}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200"
            >
              Site Settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
