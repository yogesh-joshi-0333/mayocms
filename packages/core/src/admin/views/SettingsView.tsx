import { ADMIN_PRESETS, brandStyle, SITE_PRESETS } from '../ui';
import { ColorPalette } from '../components/ColorPalette';
import { LanguagesPanel } from '../components/LanguagesPanel';
import { ServerSettingsPanel } from '../components/ServerSettingsPanel';
import { SettingsTransferPanel } from '../components/SettingsTransferPanel';
import { TelemetryPanel } from '../components/TelemetryPanel';
import { PrivacyPanel } from '../components/PrivacyPanel';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { FONT_FAMILY_KEYS, FONT_FAMILY_LABELS, type FontFamilyKey } from '../../shared/fonts';
import { useEffect, useState, type FormEvent } from 'react';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { CheckCircle2, Image as ImageIcon, Loader2, Palette, Save, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { isValidTimeZone, timeZoneNames } from '../../shared/site-date';

interface SettingsViewProps {
  settings: SiteBrandingSettings;
  onSettingsUpdated: (next: SiteBrandingSettings) => void;
  /** Shows the server settings tabs (the server checks this too). */
  isSuperAdmin?: boolean;
  /** Tab shown first (tests and deep links); defaults to General. */
  initialTab?: SettingsTab;
}

export type SettingsTab = 'general' | 'reading' | 'discussion' | 'writing' | 'datetime' | 'languages' | 'privacy' | 'transfer' | ServerTab;

/** Server settings, one tab per group of services/system/server-settings.ts; only a Super Admin sees them. */
type ServerTab = 'address' | 'email' | 'storage' | 'uploads' | 'security';
const SERVER_TABS: ReadonlyArray<readonly [ServerTab, string]> = [
  ['address', 'Site address'],
  ['email', 'Email'],
  ['storage', 'File storage'],
  ['uploads', 'Upload limits'],
  ['security', 'Security'],
];

export function SettingsView({ settings, onSettingsUpdated, isSuperAdmin = false, initialTab = 'general' }: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [form, setForm] = useState<SiteBrandingSettings>({
    postsPerPage: 10,
    blogPublic: true,
    registrationOpen: false,
    commentsEnabled: true,
    commentModeration: true,
    revisionsPerPost: 50,
    trashRetentionDays: 30,
    webhookAutoDisableAfter: 10,
    aiMonthlyBudgetTokens: 0,
    requireAltText: false,
    timezone: 'UTC',
    dateFormat: 'YYYY-MM-DD',
    faviconUrl: '',
    footerText: '',
    fontFamily: 'system',
    ...settings,
  });
  const [mediaPickerTarget, setMediaPickerTarget] = useState<'logo' | 'favicon' | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [restartKeys, setRestartKeys] = useState<string[]>([]);
  useEffect(() => {
    if (!isSuperAdmin) return;
    void fetch('/api/v1/settings/restart-required')
      .then((res) => res.json())
      .then((json: { data?: { required?: boolean; keys?: string[] } }) => {
        if (json.data?.required) setRestartKeys(json.data.keys ?? []);
      })
      .catch(() => undefined);
  }, [isSuperAdmin]);
  // Leaving with edits that were not saved asks first (U40).
  const guard = useUnsavedGuard(JSON.stringify(form), true);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);

    if (form.timezone && !isValidTimeZone(form.timezone)) {
      setError('Timezone: unknown name. Start typing and pick one from the list, like Asia/Kolkata or Europe/Berlin.');
      setSaving(false);
      return;
    }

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
      guard.markSaved(JSON.stringify(form));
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
          Configure General, Reading, Discussion, Writing, Date & Time, and White-Label Branding.
        </p>
      </div>

      <div className="flex gap-2 flex-wrap">
        {(
          [
            ['general', 'General & Branding'],
            ['reading', 'Reading'],
            ['discussion', 'Discussion'],
            ['writing', 'Writing'],
            ['datetime', 'Date & Time'],
            ['languages', 'Languages'],
            ['privacy', 'Privacy'],
            ...(isSuperAdmin ? [...SERVER_TABS, ['transfer', 'Export & history'] as const] : []),
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold transition ${
              tab === id
                ? 'text-white'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
            style={tab === id ? brandStyle(form.adminColor) : undefined}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {restartKeys.length > 0 && (
        <div className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm" role="status">
          Restart Mayo to apply the changed <code className="font-mono">mayo.config</code> setting(s):{' '}
          {restartKeys.join(', ')}. Settings saved in this admin apply at once and need no restart.
        </div>
      )}

      {savedNotice && (
        <div className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Settings saved and applied.</span>
        </div>
      )}

      {tab === 'languages' ? (
        <LanguagesPanel adminColor={form.adminColor} />
      ) : SERVER_TABS.some(([id]) => id === tab) ? (
        <ServerSettingsPanel key={tab} groupId={tab} adminColor={form.adminColor} />
      ) : tab === 'transfer' ? (
        <SettingsTransferPanel adminColor={form.adminColor} />
      ) : tab === 'privacy' ? (
        <div className="space-y-6">
          <PrivacyPanel adminColor={form.adminColor} isSuperAdmin={isSuperAdmin} />
          <TelemetryPanel adminColor={form.adminColor} />
        </div>
      ) : (
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-3xl glass p-6 space-y-5"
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
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div>
              <label htmlFor="settings-tagline" className="block text-sm font-medium text-slate-200 mb-1.5">Tagline</label>
              <input id="settings-tagline"
                type="text"
                value={form.siteTagline}
                onChange={(e) => setForm({ ...form, siteTagline: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <ColorPalette
                label="Site colour"
                value={form.primaryColor}
                presets={SITE_PRESETS}
                onChange={(v) => setForm({ ...form, primaryColor: v })}
                help="Accent colour of the public website."
              />
              <ColorPalette
                label="Admin colour"
                value={form.adminColor ?? '#111113'}
                presets={ADMIN_PRESETS}
                allowMix
                onChange={(v) => setForm({ ...form, adminColor: v })}
                help="Colour of the main buttons in this admin. Pick two colours to mix a gradient."
              />
              <div className="sm:col-span-2 space-y-4">
                <div>
                  <label htmlFor="settings-logo-url-optional" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Site Logo (Optional)
                  </label>
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <button
                      type="button"
                      onClick={() => setMediaPickerTarget('logo')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-medium"
                    >
                      <ImageIcon className="w-3.5 h-3.5" /> Choose or Upload Logo
                    </button>
                    {form.logoUrl && (
                      <>
                        <img src={form.logoUrl} alt="Site logo preview" className="h-8 w-8 rounded object-cover border border-slate-700" />
                        <button
                          type="button"
                          onClick={() => setForm({ ...form, logoUrl: '' })}
                          aria-label="Clear site logo"
                          className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                  <input
                    id="settings-logo-url-optional"
                    type="text"
                    value={form.logoUrl}
                    onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                    placeholder="Or paste logo URL"
                    className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="settings-favicon-url" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Favicon (Optional)
                  </label>
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <button
                      type="button"
                      onClick={() => setMediaPickerTarget('favicon')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-medium"
                    >
                      <ImageIcon className="w-3.5 h-3.5" /> Choose or Upload Favicon
                    </button>
                    {form.faviconUrl && (
                      <>
                        <img src={form.faviconUrl} alt="Favicon preview" className="h-6 w-6 rounded object-cover border border-slate-700" />
                        <button
                          type="button"
                          onClick={() => setForm({ ...form, faviconUrl: '' })}
                          aria-label="Clear favicon"
                          className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                  <input
                    id="settings-favicon-url"
                    type="text"
                    value={form.faviconUrl ?? ''}
                    onChange={(e) => setForm({ ...form, faviconUrl: e.target.value })}
                    placeholder="Or paste favicon URL (defaults to /favicon.svg)"
                    className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="settings-font-family" className="block text-sm font-medium text-slate-200 mb-1.5">
                      Public Theme Font
                    </label>
                    <select
                      id="settings-font-family"
                      value={form.fontFamily ?? 'system'}
                      onChange={(e) => setForm({ ...form, fontFamily: e.target.value as FontFamilyKey })}
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    >
                      {FONT_FAMILY_KEYS.map((key) => (
                        <option key={key} value={key}>
                          {FONT_FAMILY_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="settings-footer-text" className="block text-sm font-medium text-slate-200 mb-1.5">
                      Footer Text (Optional)
                    </label>
                    <input
                      id="settings-footer-text"
                      type="text"
                      maxLength={300}
                      value={form.footerText ?? ''}
                      onChange={(e) => setForm({ ...form, footerText: e.target.value })}
                      placeholder="Plain text (replaces default copyright)"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="settings-help-url" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Help links (Optional)
                    </label>
                    <input
                      id="settings-help-url"
                      type="text"
                      maxLength={300}
                      value={form.helpUrl ?? ''}
                      onChange={(e) => setForm({ ...form, helpUrl: e.target.value })}
                      placeholder="Empty = Mayo docs, off = hide, or https://your-docs.example/"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={form.registrationOpen ?? false}
                    onChange={(e) => setForm({ ...form, registrationOpen: e.target.checked })}
                  />
                  Allow anyone to register as a Subscriber (public /register page)
                </label>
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
                className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
            <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.requireAltText ?? false}
                onChange={(e) => setForm({ ...form, requireAltText: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                Require a description for every image before publishing
                <span className="block text-xs text-slate-400">
                  Off: the editor warns about images with no description but still publishes. On: publishing is
                  blocked until each image is described or marked decorative.
                </span>
              </span>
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

        {tab === 'writing' && (
          <div>
            <label htmlFor="settings-revisions-per-post" className="block text-sm font-medium text-slate-200 mb-1.5">
              Revisions kept per post
            </label>
            <input id="settings-revisions-per-post"
              type="number"
              min={0}
              max={500}
              value={form.revisionsPerPost ?? 50}
              onChange={(e) => setForm({ ...form, revisionsPerPost: Number(e.target.value) })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <p className="mt-1 text-xs text-slate-400">How many old versions of each post are kept. 0 keeps none.</p>
            <label htmlFor="settings-trash-retention" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Trash kept for
            </label>
            <select id="settings-trash-retention"
              value={form.trashRetentionDays ?? 30}
              onChange={(e) => setForm({ ...form, trashRetentionDays: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={0}>Never delete</option>
            </select>
            <p className="mt-1 text-xs text-slate-400">Trashed content older than this is deleted for good by the daily purge.</p>
            <label htmlFor="settings-webhook-auto-disable" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Turn a webhook off after failed deliveries
            </label>
            <select id="settings-webhook-auto-disable"
              value={form.webhookAutoDisableAfter ?? 10}
              onChange={(e) => setForm({ ...form, webhookAutoDisableAfter: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={5}>5 in a row</option>
              <option value={10}>10 in a row</option>
              <option value={20}>20 in a row</option>
              <option value={0}>Never</option>
            </select>
            <p className="mt-1 text-xs text-slate-400">When a receiver keeps failing, the webhook is turned off and admins get a notice.</p>
            <label htmlFor="settings-ai-budget" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Monthly AI budget (tokens, 0 = no cap)
            </label>
            <input id="settings-ai-budget"
              type="number"
              min={0}
              value={form.aiMonthlyBudgetTokens ?? 0}
              onChange={(e) => setForm({ ...form, aiMonthlyBudgetTokens: Math.max(0, Number(e.target.value) || 0) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <p className="mt-1 text-xs text-slate-400">Caps the built-in AI assistant per calendar month: it warns at 80% and stops at 100%.</p>
          </div>
        )}

        {tab === 'datetime' && (
          <>
            {/* Scan B8: links are fixed (no permalink structure setting yet), so only show them. */}
            <p className="text-sm text-slate-400">
              Page links are <code className="font-mono text-slate-200">/&lt;slug&gt;</code>; posts and other content types use{' '}
              <code className="font-mono text-slate-200">/&lt;type&gt;/&lt;slug&gt;</code>.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="settings-timezone" className="block text-sm font-medium text-slate-200 mb-1.5">Timezone</label>
                <input id="settings-timezone"
                  type="text"
                  list="settings-timezone-list"
                  value={form.timezone ?? 'UTC'}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <datalist id="settings-timezone-list">
                  {timeZoneNames().map((tz) => <option key={tz} value={tz} />)}
                </datalist>
                <p className="mt-1 text-xs text-slate-400">Start typing and pick from the list. For example UTC, Europe/Berlin or Asia/Kolkata.</p>
              </div>
              <div>
                <label htmlFor="settings-date-format" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Date Format
                </label>
                <input id="settings-date-format"
                  type="text"
                  value={form.dateFormat ?? 'YYYY-MM-DD'}
                  onChange={(e) => setForm({ ...form, dateFormat: e.target.value })}
                  className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <p className="mt-1 text-xs text-slate-400">YYYY MM DD, MMMM (March), D, HH:mm, h:mm A; [text] is kept.</p>
              </div>
            </div>
          </>
        )}

        <div className="pt-2 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(form.adminColor)}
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
      )}

      <MediaLibraryModal
        open={mediaPickerTarget !== null}
        settings={form}
        onClose={() => setMediaPickerTarget(null)}
        onSelect={(asset) => {
          if (mediaPickerTarget === 'logo') {
            setForm({ ...form, logoUrl: asset.url });
          } else if (mediaPickerTarget === 'favicon') {
            setForm({ ...form, faviconUrl: asset.url });
          }
          setMediaPickerTarget(null);
        }}
      />
    </div>
  );
}
