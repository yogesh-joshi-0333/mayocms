import { brandStyle } from '../ui';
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
      <div className="rounded-3xl glass p-7">
        <h1 className="text-3xl sm:text-4xl font-extrabold text-slate-50">Welcome back, {user.displayName}</h1>
        <p className="text-base text-slate-300 mt-2">
          Managing <strong className="text-slate-200">{settings.siteTitle}</strong>
          {settings.siteTagline ? ` — ${settings.siteTagline}` : ''}
        </p>
      </div>

      {/* At a Glance */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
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

        <button
          type="button"
          onClick={() => onNavigate('/admin/comments')}
          className="text-left rounded-3xl glass p-5"
        >
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <MessageSquare className="w-5 h-5" aria-hidden="true" /> Comments
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{stats?.totalComments ?? '—'}</p>
          <p className="text-sm text-slate-300 mt-2">
            {stats?.pendingComments ?? 0} pending moderation
          </p>
        </button>

        <div className="rounded-3xl glass p-5">
          <div className="flex items-center gap-2.5 text-slate-100 text-base font-bold">
            <Users className="w-5 h-5" aria-hidden="true" /> Users & Media
          </div>
          <p className="text-4xl font-extrabold text-slate-50 mt-3">{stats?.users ?? '—'}</p>
          <p className="text-sm text-slate-300 mt-2">{stats?.media ?? 0} media files</p>
        </div>
      </div>

      {/* Quick Draft + Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={(e) => void handleQuickDraft(e)}
          className="rounded-3xl glass p-6 space-y-4"
        >
          <h2 className="text-2xl font-extrabold text-slate-50">Quick Draft</h2>
          {draftSaved && (
            <p className="text-xs text-emerald-400">Draft saved! View it in Posts.</p>
          )}
          <input
            type="text"
            required
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="Title"
            className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <textarea
            rows={3}
            value={draftBody}
            onChange={(e) => setDraftBody(e.target.value)}
            placeholder="What's on your mind?"
            className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={savingDraft}
            className="inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-semibold text-white"
            style={brandStyle(settings.primaryColor)}
          >
            <Send className="w-3.5 h-3.5" /> {savingDraft ? 'Saving...' : 'Save Draft'}
          </button>
        </form>

        <div className="rounded-3xl glass p-6 space-y-3">
          <h2 className="text-2xl font-extrabold text-slate-50">Platform Status</h2>
          <div className="text-sm text-slate-300 space-y-2">
            <p className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              Role: <strong>{user.role}</strong> ({user.permissions.length} permissions)
            </p>
            <p className="flex items-center gap-2">
              <Palette className="w-5 h-5" aria-hidden="true" />
              White-label Brand: <strong>{settings.brandName}</strong>
            </p>
          </div>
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
        </div>
      </div>
    </div>
  );
}
