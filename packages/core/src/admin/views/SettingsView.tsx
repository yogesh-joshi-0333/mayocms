import { brandStyle } from '../../shared/contrast';
import { useState, type FormEvent } from 'react';
import { CheckCircle2, Loader2, Palette, Save } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface SettingsViewProps {
  settings: SiteBrandingSettings;
  onSettingsUpdated: (next: SiteBrandingSettings) => void;
}

type SettingsTab = 'general' | 'reading' | 'discussion' | 'permalinks';

export function SettingsView({ settings, onSettingsUpdated }: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [form, setForm] = useState<SiteBrandingSettings>({
    postsPerPage: 10,
    blogPublic: true,
    commentsEnabled: true,
    commentModeration: true,
    permalinkStructure: '/:postType/:slug',
    timezone: 'UTC',
    dateFormat: 'YYYY-MM-DD',
    ...settings,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);

    try {
      const res = await fetch('/api/v1/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });

      const json = (await res.json()) as {
        success: boolean;
        data?: SiteBrandingSettings;
        error?: { message: string };
      };

      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to save settings.');
      }

      onSettingsUpdated(json.data);
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unexpected error saving settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <Palette className="w-6 h-6 text-blue-400" /> Site Settings & Branding
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Configure General, Reading, Discussion, Permalinks, and White-Label Branding.
        </p>
      </div>

      <div className="flex gap-2 flex-wrap">
        {(
          [
            ['general', 'General & Branding'],
            ['reading', 'Reading'],
            ['discussion', 'Discussion'],
            ['permalinks', 'Permalinks'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
              tab === id
                ? 'text-white'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
            style={tab === id ? brandStyle(form.primaryColor) : undefined}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {savedNotice && (
        <div className="p-3.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Settings saved and applied.</span>
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-5"
      >
        {tab === 'general' && (
          <>
            <div>
              <label htmlFor="settings-site-title" className="block text-sm font-medium text-slate-200 mb-1.5">Site Title</label>
              <input id="settings-site-title"
                type="text"
                required
                value={form.siteTitle}
                onChange={(e) => setForm({ ...form, siteTitle: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div>
              <label htmlFor="settings-tagline" className="block text-sm font-medium text-slate-200 mb-1.5">Tagline</label>
              <input id="settings-tagline"
                type="text"
                value={form.siteTagline}
                onChange={(e) => setForm({ ...form, siteTagline: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div>
              <label htmlFor="settings-white-label-brand-name" className="block text-sm font-medium text-slate-200 mb-1.5">
                White-Label Brand Name
              </label>
              <input id="settings-white-label-brand-name"
                type="text"
                required
                value={form.brandName}
                onChange={(e) => setForm({ ...form, brandName: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-200 mb-1.5">
                  Primary Accent Color
                </label>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="Pick brand colour"
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(form.primaryColor) ? form.primaryColor : '#3b82f6'}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    className="h-10 w-12 rounded cursor-pointer bg-slate-950 border border-slate-700 p-1"
                  />
                  <input
                    type="text"
                    required
                    pattern="^#[0-9a-fA-F]{6}$"
                    aria-label="Brand colour (hex code)"
                    value={form.primaryColor}
                    onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    className="flex-1 px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="settings-logo-url-optional" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Logo URL (Optional)
                </label>
                <input id="settings-logo-url-optional"
                  type="text"
                  value={form.logoUrl}
                  onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>
            </div>
          </>
        )}

        {tab === 'reading' && (
          <>
            <div>
              <label htmlFor="settings-blog-pages-show-at-most" className="block text-sm font-medium text-slate-200 mb-1.5">
                Blog pages show at most
              </label>
              <input id="settings-blog-pages-show-at-most"
                type="number"
                min={1}
                max={100}
                value={form.postsPerPage ?? 10}
                onChange={(e) => setForm({ ...form, postsPerPage: Number(e.target.value) })}
                className="w-32 px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.blogPublic ?? true}
                onChange={(e) => setForm({ ...form, blogPublic: e.target.checked })}
              />
              Allow search engines to index this site
            </label>
          </>
        )}

        {tab === 'discussion' && (
          <div className="space-y-3">
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.commentsEnabled ?? true}
                onChange={(e) => setForm({ ...form, commentsEnabled: e.target.checked })}
              />
              Allow people to submit comments on new posts
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.commentModeration ?? true}
                onChange={(e) => setForm({ ...form, commentModeration: e.target.checked })}
              />
              Comment must be manually approved before appearing publicly
            </label>
          </div>
        )}

        {tab === 'permalinks' && (
          <>
            <div>
              <label htmlFor="settings-permalink-structure" className="block text-sm font-medium text-slate-200 mb-1.5">
                Permalink Structure
              </label>
              <select id="settings-permalink-structure"
                value={form.permalinkStructure ?? '/:postType/:slug'}
                onChange={(e) => setForm({ ...form, permalinkStructure: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
              >
                <option value="/:postType/:slug">Post Type & Name (/:postType/:slug)</option>
                <option value="/:slug">Post Name (/:slug)</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="settings-timezone" className="block text-sm font-medium text-slate-200 mb-1.5">Timezone</label>
                <input id="settings-timezone"
                  type="text"
                  value={form.timezone ?? 'UTC'}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>
              <div>
                <label htmlFor="settings-date-format" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Date Format
                </label>
                <input id="settings-date-format"
                  type="text"
                  value={form.dateFormat ?? 'YYYY-MM-DD'}
                  onChange={(e) => setForm({ ...form, dateFormat: e.target.value })}
                  className="w-full px-3.5 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>
            </div>
          </>
        )}

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(form.primaryColor)}
          >
            {saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> Saving...
              </>
            ) : (
              <>
                <Save className="w-4 h-4" /> Save Changes
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
