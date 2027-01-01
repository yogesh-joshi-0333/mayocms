import { NumberInput } from '../components/NumberInput';
import { FieldError, fieldErrorsFrom, focusFirstFieldError, invalidProps, type FieldErrors } from '../components/FieldError';
import { SectionTabs } from '../components/SectionTabs';
import { ADMIN_PRESETS, brandStyle, SITE_PRESETS, plainErrorMessage } from '../ui';
import { ColorPalette } from '../components/ColorPalette';
import { LanguagesPanel } from '../components/LanguagesPanel';
import { ServerSettingsPanel } from '../components/ServerSettingsPanel';
import { SettingsTransferPanel } from '../components/SettingsTransferPanel';
import { TelemetryPanel } from '../components/TelemetryPanel';
import { PrivacyPanel } from '../components/PrivacyPanel';
import { MediaLibraryModal } from '../components/MediaLibraryModal';
import { FONT_FAMILY_KEYS, FONT_FAMILY_LABELS, type FontFamilyKey } from '../../shared/fonts';
import { useEffect, useRef, useState } from 'react';
import { BusyButton, runOnce } from '../components/BusyButton';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { CheckCircle2, Image as ImageIcon, Palette, Save, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { isValidTimeZone, timeZoneNames } from '../../shared/site-date';

interface SettingsViewProps {
  settings: SiteBrandingSettings;
  onSettingsUpdated: (next: SiteBrandingSettings) => void;
  /** Shows the server settings tabs (the server checks this too). */
  isSuperAdmin?: boolean;
  /** Tab shown first (tests and deep links); defaults to General. */
  /** The address query; `?tab=` picks the section. */
  search?: string;
  initialTab?: SettingsTab;
}

export type SettingsTab = 'general' | 'reading' | 'discussion' | 'writing' | 'datetime' | 'languages' | 'privacy' | 'transfer' | ServerTab;

/** Server settings, one tab per group of services/system/server-settings.ts; only a Super Admin sees them. */
type ServerTab = 'address' | 'email' | 'storage' | 'uploads' | 'security' | 'operations';
const SERVER_TABS: ReadonlyArray<readonly [ServerTab, string]> = [
  ['address', 'Site address'],
  ['email', 'Email'],
  ['storage', 'File storage'],
  ['uploads', 'Upload limits'],
  ['security', 'Security'],
  ['operations', 'Server operation'],
];

/** The section named in the address (`/admin/settings?tab=email`); server sections only for a Super Admin. */
export const settingsTabFrom = (search: string, isSuperAdmin: boolean): SettingsTab => {
  const id = new URLSearchParams(search).get('tab') as SettingsTab;
  const open: SettingsTab[] = ['reading', 'discussion', 'writing', 'datetime', 'languages', 'privacy'];
  const server: SettingsTab[] = [...SERVER_TABS.map(([t]) => t), 'transfer'];
  return open.includes(id) || (isSuperAdmin && server.includes(id)) ? id : 'general';
};

/** Server field name -> the tab and box that show its refusal (a save sends every tab at once). */
export const SETTINGS_FIELD_TARGETS: Record<string, { tab: SettingsTab; id: string }> = {
  siteTitle: { tab: 'general', id: 'settings-site-title' },
  siteTagline: { tab: 'general', id: 'settings-tagline' },
  brandName: { tab: 'general', id: 'settings-white-label-brand-name' },
  primaryColor: { tab: 'general', id: 'settings-primary-color' },
  adminColor: { tab: 'general', id: 'settings-admin-color' },
  logoUrl: { tab: 'general', id: 'settings-logo-url-optional' },
  faviconUrl: { tab: 'general', id: 'settings-favicon-url' },
  fontFamily: { tab: 'general', id: 'settings-font-family' },
  footerText: { tab: 'general', id: 'settings-footer-text' },
  helpUrl: { tab: 'general', id: 'settings-help-url' },
  hiddenAdminMenus: { tab: 'general', id: 'settings-hidden-admin-menus' },
  layoutLockedRoles: { tab: 'general', id: 'settings-layout-locked-roles' },
  registrationOpen: { tab: 'general', id: 'settings-registration-open' },
  postsPerPage: { tab: 'reading', id: 'settings-blog-pages-show-at-most' },
  blogPublic: { tab: 'reading', id: 'settings-blog-public' },
  defaultCategoryId: { tab: 'reading', id: 'settings-default-category' },
  requireAltText: { tab: 'reading', id: 'settings-require-alt-text' },
  sitemapExcludedPostTypes: { tab: 'reading', id: 'settings-sitemap-excluded-types' },
  commentsEnabled: { tab: 'discussion', id: 'settings-comments-enabled' },
  commentModeration: { tab: 'discussion', id: 'settings-comment-moderation' },
  revisionsPerPost: { tab: 'writing', id: 'settings-revisions-per-post' },
  mediaQuotaMb: { tab: 'writing', id: 'settings-media-quota' },
  trashRetentionDays: { tab: 'writing', id: 'settings-trash-retention' },
  pageCacheMaxEntries: { tab: 'writing', id: 'settings-page-cache-size' },
  pageCacheTtlMinutes: { tab: 'writing', id: 'settings-page-cache-ttl' },
  backupIntervalHours: { tab: 'writing', id: 'settings-backup-interval' },
  backupRetentionCount: { tab: 'writing', id: 'settings-backup-retention' },
  backupAgeAlertDays: { tab: 'writing', id: 'settings-backup-age-alert' },
  webhookAutoDisableAfter: { tab: 'writing', id: 'settings-webhook-auto-disable' },
  jobsOldestPendingAlertMinutes: { tab: 'writing', id: 'settings-jobs-alert-minutes' },
  jobDefaultMaxAttempts: { tab: 'writing', id: 'settings-job-tries' },
  jobRetryBackoffCapSeconds: { tab: 'writing', id: 'settings-job-backoff-cap' },
  jobDeadNoticeHours: { tab: 'writing', id: 'settings-job-dead-notice' },
  jobHistoryRetentionDays: { tab: 'writing', id: 'settings-job-history' },
  jobWorkerConcurrency: { tab: 'writing', id: 'settings-job-concurrency' },
  jobStaleMinutes: { tab: 'writing', id: 'settings-job-stale' },
  settingsHistoryKeep: { tab: 'writing', id: 'settings-history-keep' },
  aiMonthlyBudgetTokens: { tab: 'writing', id: 'settings-ai-budget' },
  auditRetentionDays: { tab: 'writing', id: 'settings-audit-retention' },
  timezone: { tab: 'datetime', id: 'settings-timezone' },
  dateFormat: { tab: 'datetime', id: 'settings-date-format' },
};

export function SettingsView({ settings, onSettingsUpdated, isSuperAdmin = false, search = '', initialTab = settingsTabFrom(search, isSuperAdmin) }: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [emailReady, setEmailReady] = useState<boolean | null>(null);
  const [form, setForm] = useState<SiteBrandingSettings>({
    postsPerPage: 10,
    blogPublic: true,
    registrationOpen: false,
    commentsEnabled: true,
    commentModeration: true,
    revisionsPerPost: 50,
    mediaQuotaMb: 0,
    trashRetentionDays: 30,
    webhookAutoDisableAfter: 10,
    auditRetentionDays: 365,
    aiMonthlyBudgetTokens: 0,
    pageCacheMaxEntries: 200,
    pageCacheTtlMinutes: 10,
    backupIntervalHours: 24,
    backupRetentionCount: 10,
    jobHistoryRetentionDays: 7,
    backupAgeAlertDays: 7,
    jobWorkerConcurrency: 1,
    jobStaleMinutes: 15,
    jobDefaultMaxAttempts: 3,
    jobRetryBackoffCapSeconds: 60,
    jobDeadNoticeHours: 1,
    settingsHistoryKeep: 20,
    requireAltText: false,
    defaultCategoryId: '',
    timezone: 'UTC',
    dateFormat: 'YYYY-MM-DD',
    faviconUrl: '',
    footerText: '',
    fontFamily: 'system',
    ...settings,
  });
  const [mediaPickerTarget, setMediaPickerTarget] = useState<'logo' | 'favicon' | null>(null);
  const [saving, setSaving] = useState(false);
  /** One save request at a time, whichever button or Enter key asks. */
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [savedNotice, setSavedNotice] = useState(false);
  const [restartKeys, setRestartKeys] = useState<string[]>([]);
  const [categories, setCategories] = useState<Array<{ id: string; name: string; slug?: string }>>([]);
  useEffect(() => {
    void fetch('/api/v1/taxonomies/category/terms?limit=500')
      .then((res) => res.json())
      .then((json: { data?: { items?: Array<{ id: string; name: string; slug?: string }> } }) => setCategories(json.data?.items ?? []))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!isSuperAdmin) return;
    void fetch('/api/v1/settings/restart-required')
      .then((res) => res.json())
      .then((json: { data?: { required?: boolean; keys?: string[] } }) => {
        if (json.data?.required) setRestartKeys(json.data.keys ?? []);
      })
      .catch(() => undefined);
  }, [isSuperAdmin]);
  // Sign-up without a mail setup leaves people waiting for a link that never comes: say so next to the switch.
  useEffect(() => {
    if (!form.registrationOpen || emailReady !== null) return;
    void fetch('/api/v1/tools/dashboard-stats')
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { data?: { emailConfigured?: boolean } } | null) => setEmailReady(json?.data?.emailConfigured ?? true))
      .catch(() => setEmailReady(true));
  }, [form.registrationOpen, emailReady]);
  // Leaving with edits that were not saved asks first (U40).
  const guard = useUnsavedGuard(JSON.stringify(form), true);

  // An answer about the last save must not stand beside newer, unsaved changes.
  // Switching tab alone keeps it: a refused field may live on another tab, and
  // the save moves there to show the refusal beside the field.
  useEffect(() => {
    setSavedNotice(false);
  }, [form, tab]);
  useEffect(() => {
    setError(null);
    setFieldErrors({});
  }, [form]);

  const submit = async () => {
    setError(null);
    setFieldErrors({});
    setSavedNotice(false);

    if (form.timezone && !isValidTimeZone(form.timezone)) {
      const message = 'Unknown timezone name. Start typing and pick one from the list, like Asia/Kolkata or Europe/Berlin.';
      setError(`Timezone: ${message}`);
      setFieldErrors({ timezone: message });
      setTab('datetime');
      focusFirstFieldError({ timezone: message }, (f) => SETTINGS_FIELD_TARGETS[f]?.id);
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
        error?: { message: string; details?: unknown };
      };

      if (!res.ok || !json.success || !json.data) {
        // Beside the field, not only beside Save: the server names each field,
        // and it may sit on another tab than the one Save was pressed on.
        const fields = fieldErrorsFrom(json.error);
        setFieldErrors(fields);
        const first = Object.keys(fields).find((f) => SETTINGS_FIELD_TARGETS[f]);
        if (first) setTab(SETTINGS_FIELD_TARGETS[first]!.tab);
        focusFirstFieldError(fields, (f) => SETTINGS_FIELD_TARGETS[f]?.id);
        throw new Error(json.error?.message ?? 'Failed to save settings.');
      }

      onSettingsUpdated(json.data);
      guard.markSaved(JSON.stringify(form));
      setSavedNotice(true);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unexpected error saving settings.'));
    }
  };
  const submitOnce = () => runOnce(submitting, submit, setSaving);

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

      <SectionTabs<SettingsTab>
        label="Settings sections"
        active={tab}
        onSelect={setTab}
        color={form.adminColor}
        tabs={[
          ['general', 'General & Branding'],
          ['reading', 'Reading'],
          ['discussion', 'Discussion'],
          ['writing', 'Writing & upkeep'],
          ['datetime', 'Date & Time'],
          ['languages', 'Languages'],
          ['privacy', 'Privacy'],
          ...(isSuperAdmin ? [...SERVER_TABS, ['transfer', 'Export & history'] as const] : []),
        ]}
      />

      {restartKeys.length > 0 && (
        <div className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm" role="status">
          Restart Mayo to apply the changed <code className="font-mono">mayo.config</code> {restartKeys.length === 1 ? 'setting' : 'settings'}:{' '}
          {restartKeys.join(', ')}. Settings saved in this admin apply at once and need no restart.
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
        onSubmit={(e) => { e.preventDefault(); void submitOnce(); }}
        className="rounded-3xl glass p-6 space-y-5"
      >
        {tab === 'general' && (
          <>
            <div>
              <label htmlFor="settings-site-title" className="block text-sm font-medium text-slate-200 mb-1.5">Site Title</label>
              <input id="settings-site-title" {...invalidProps(fieldErrors, 'siteTitle', 'settings-site-title')}
                type="text"
                required
                value={form.siteTitle}
                onChange={(e) => setForm({ ...form, siteTitle: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            <FieldError id="settings-site-title" errors={fieldErrors} field="siteTitle" />
            </div>
            <div>
              <label htmlFor="settings-tagline" className="block text-sm font-medium text-slate-200 mb-1.5">Tagline</label>
              <input id="settings-tagline" {...invalidProps(fieldErrors, 'siteTagline', 'settings-tagline')}
                type="text"
                value={form.siteTagline}
                onChange={(e) => setForm({ ...form, siteTagline: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            <FieldError id="settings-tagline" errors={fieldErrors} field="siteTagline" />
            </div>
            <div>
              <label htmlFor="settings-white-label-brand-name" className="block text-sm font-medium text-slate-200 mb-1.5">
                White-Label Brand Name
              </label>
              <input id="settings-white-label-brand-name" {...invalidProps(fieldErrors, 'brandName', 'settings-white-label-brand-name')}
                type="text"
                required
                value={form.brandName}
                onChange={(e) => setForm({ ...form, brandName: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            <FieldError id="settings-white-label-brand-name" errors={fieldErrors} field="brandName" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div id="settings-primary-color" tabIndex={-1}>
              <ColorPalette
                label="Site colour"
                value={form.primaryColor}
                presets={SITE_PRESETS}
                onChange={(v) => setForm({ ...form, primaryColor: v })}
                help="Accent colour of the public website."
              />
              <FieldError id="settings-primary-color" errors={fieldErrors} field="primaryColor" />
              </div>
              <div id="settings-admin-color" tabIndex={-1}>
              <ColorPalette
                label="Admin colour"
                value={form.adminColor ?? '#111113'}
                presets={ADMIN_PRESETS}
                allowMix
                onChange={(v) => setForm({ ...form, adminColor: v })}
                help="Colour of the main buttons in this admin. Pick two colours to mix a gradient."
              />
              <FieldError id="settings-admin-color" errors={fieldErrors} field="adminColor" />
              </div>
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
                    id="settings-logo-url-optional" {...invalidProps(fieldErrors, 'logoUrl', 'settings-logo-url-optional')}
                    type="text"
                    value={form.logoUrl}
                    onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                    placeholder="Or paste logo URL"
                    className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
            <FieldError id="settings-logo-url-optional" errors={fieldErrors} field="logoUrl" />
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
                    id="settings-favicon-url" {...invalidProps(fieldErrors, 'faviconUrl', 'settings-favicon-url')}
                    type="text"
                    value={form.faviconUrl ?? ''}
                    onChange={(e) => setForm({ ...form, faviconUrl: e.target.value })}
                    placeholder="Or paste favicon URL (defaults to /favicon.svg)"
                    className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
            <FieldError id="settings-favicon-url" errors={fieldErrors} field="faviconUrl" />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="settings-font-family" className="block text-sm font-medium text-slate-200 mb-1.5">
                      Public Theme Font
                    </label>
                    <select
                      id="settings-font-family" {...invalidProps(fieldErrors, 'fontFamily', 'settings-font-family')}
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
            <FieldError id="settings-font-family" errors={fieldErrors} field="fontFamily" />
                  </div>
                  <div>
                    <label htmlFor="settings-footer-text" className="block text-sm font-medium text-slate-200 mb-1.5">
                      Footer Text (Optional)
                    </label>
                    <input
                      id="settings-footer-text" {...invalidProps(fieldErrors, 'footerText', 'settings-footer-text')}
                      type="text"
                      maxLength={300}
                      value={form.footerText ?? ''}
                      onChange={(e) => setForm({ ...form, footerText: e.target.value })}
                      placeholder="Plain text (replaces default copyright)"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
            <FieldError id="settings-footer-text" errors={fieldErrors} field="footerText" />
                  </div>
                  <div>
                    <label htmlFor="settings-help-url" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Help links (Optional)
                    </label>
                    <input
                      id="settings-help-url" {...invalidProps(fieldErrors, 'helpUrl', 'settings-help-url')}
                      type="text"
                      maxLength={300}
                      value={form.helpUrl ?? ''}
                      onChange={(e) => setForm({ ...form, helpUrl: e.target.value })}
                      placeholder="Empty = Mayo docs, off = hide, or https://your-docs.example/"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
            <FieldError id="settings-help-url" errors={fieldErrors} field="helpUrl" />
                  </div>
                  <div>
                    <label htmlFor="settings-hidden-admin-menus" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Hidden admin menus (Optional)
                    </label>
                    <input
                      id="settings-hidden-admin-menus" {...invalidProps(fieldErrors, 'hiddenAdminMenus', 'settings-hidden-admin-menus')}
                      type="text"
                      maxLength={500}
                      value={form.hiddenAdminMenus ?? ''}
                      onChange={(e) => setForm({ ...form, hiddenAdminMenus: e.target.value })}
                      placeholder="Menu names, comma separated: media, plugins, marketplace"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
            <FieldError id="settings-hidden-admin-menus" errors={fieldErrors} field="hiddenAdminMenus" />
                    <p className="text-xs text-slate-500 mt-1">For client sites. Dashboard, Settings and My account always stay, and a super-admin still sees every menu. Hiding a menu does not change permissions.</p>
                  </div>
                  <div>
                    <label htmlFor="settings-layout-locked-roles" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      Layout-locked roles (Optional)
                    </label>
                    <input
                      id="settings-layout-locked-roles" {...invalidProps(fieldErrors, 'layoutLockedRoles', 'settings-layout-locked-roles')}
                      type="text"
                      maxLength={500}
                      value={form.layoutLockedRoles ?? ''}
                      onChange={(e) => setForm({ ...form, layoutLockedRoles: e.target.value })}
                      placeholder="Role names, comma separated: author, editor"
                      className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                    />
            <FieldError id="settings-layout-locked-roles" errors={fieldErrors} field="layoutLockedRoles" />
                    <p className="text-xs text-slate-500 mt-1">These roles may change words and pictures in a page, but the server refuses layout changes (adding, removing, reordering or restyling blocks).</p>
                  </div>
                </div>
                <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer pt-1">
                  <input
                    id="settings-registration-open" {...invalidProps(fieldErrors, 'registrationOpen', 'settings-registration-open')}
                    type="checkbox"
                    checked={form.registrationOpen ?? false}
                    onChange={(e) => setForm({ ...form, registrationOpen: e.target.checked })}
                  />
            <FieldError id="settings-registration-open" errors={fieldErrors} field="registrationOpen" />
                  Allow anyone to register as a Subscriber (public /register page)
                </label>
                {form.registrationOpen && emailReady === false && (
                  <p role="note" className="text-xs text-amber-400">
                    This site cannot send email yet, so new members get no link to confirm their address. Set up email (Settings, Email), or approve each person under Users.
                  </p>
                )}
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
              <NumberInput id="settings-blog-pages-show-at-most" {...invalidProps(fieldErrors, 'postsPerPage', 'settings-blog-pages-show-at-most')}
                min={1}
                max={100}
                value={form.postsPerPage ?? 10}
                onChange={(n) => setForm({ ...form, postsPerPage: n })}
                className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            <FieldError id="settings-blog-pages-show-at-most" errors={fieldErrors} field="postsPerPage" />
            </div>
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                id="settings-blog-public" {...invalidProps(fieldErrors, 'blogPublic', 'settings-blog-public')}
                type="checkbox"
                checked={form.blogPublic ?? true}
                onChange={(e) => setForm({ ...form, blogPublic: e.target.checked })}
              />
            <FieldError id="settings-blog-public" errors={fieldErrors} field="blogPublic" />
              Allow search engines to index this site
            </label>
            <div>
              <label htmlFor="settings-default-category" className="block text-sm font-medium text-slate-200 mb-1.5">
                Default post category
              </label>
              <select id="settings-default-category" {...invalidProps(fieldErrors, 'defaultCategoryId', 'settings-default-category')}
                value={form.defaultCategoryId ?? ''}
                onChange={(e) => setForm({ ...form, defaultCategoryId: e.target.value })}
                className="w-64 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              >
                <option value="">Uncategorized</option>
                {categories.filter((c) => c.slug !== 'uncategorized').map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            <FieldError id="settings-default-category" errors={fieldErrors} field="defaultCategoryId" />
              <span className="block text-xs text-slate-400 mt-1">
                A new post with no category gets this one. The default category cannot be deleted.
              </span>
            </div>
            <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                id="settings-require-alt-text" {...invalidProps(fieldErrors, 'requireAltText', 'settings-require-alt-text')}
                type="checkbox"
                checked={form.requireAltText ?? false}
                onChange={(e) => setForm({ ...form, requireAltText: e.target.checked })}
                className="mt-0.5"
              />
            <FieldError id="settings-require-alt-text" errors={fieldErrors} field="requireAltText" />
              <span>
                Require a description for every image before publishing
                <span className="block text-xs text-slate-400">
                  Off: the editor warns about images with no description but still publishes. On: publishing is
                  blocked until each image is described or marked decorative.
                </span>
              </span>
            </label>
            <div>
              <label htmlFor="settings-sitemap-excluded-types" className="block text-sm font-medium text-slate-200 mb-1.5">
                Post types left out of the sitemap
              </label>
              <input id="settings-sitemap-excluded-types" {...invalidProps(fieldErrors, 'sitemapExcludedPostTypes', 'settings-sitemap-excluded-types')}
                type="text"
                value={form.sitemapExcludedPostTypes ?? ''}
                onChange={(e) => setForm({ ...form, sitemapExcludedPostTypes: e.target.value })}
                placeholder="product, event"
                className="w-64 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            <FieldError id="settings-sitemap-excluded-types" errors={fieldErrors} field="sitemapExcludedPostTypes" />
              <p className="mt-1 text-xs text-slate-400">Comma-separated post type slugs whose published posts are not listed in sitemap.xml. Leave empty to list every public type.</p>
            </div>
          </>
        )}

        {tab === 'discussion' && (
          <div className="space-y-3">
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                id="settings-comments-enabled" {...invalidProps(fieldErrors, 'commentsEnabled', 'settings-comments-enabled')}
                type="checkbox"
                checked={form.commentsEnabled ?? true}
                onChange={(e) => setForm({ ...form, commentsEnabled: e.target.checked })}
              />
            <FieldError id="settings-comments-enabled" errors={fieldErrors} field="commentsEnabled" />
              Allow people to submit comments on new posts
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                id="settings-comment-moderation" {...invalidProps(fieldErrors, 'commentModeration', 'settings-comment-moderation')}
                type="checkbox"
                checked={form.commentModeration ?? true}
                onChange={(e) => setForm({ ...form, commentModeration: e.target.checked })}
              />
            <FieldError id="settings-comment-moderation" errors={fieldErrors} field="commentModeration" />
              Comment must be manually approved before appearing publicly
            </label>
          </div>
        )}

        {tab === 'writing' && (
          <div>
            <h2 className="text-base font-bold text-slate-100">Writing</h2>
            <label htmlFor="settings-revisions-per-post" className="block text-sm font-medium text-slate-200 mb-1.5 mt-4">
              Revisions kept per post
            </label>
            <NumberInput id="settings-revisions-per-post" {...invalidProps(fieldErrors, 'revisionsPerPost', 'settings-revisions-per-post')}
              min={0}
              max={500}
              value={form.revisionsPerPost ?? 50}
              onChange={(n) => setForm({ ...form, revisionsPerPost: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-revisions-per-post" errors={fieldErrors} field="revisionsPerPost" />
            <p className="mt-1 text-xs text-slate-400">How many old versions of each post are kept. 0 keeps none.</p>
            <label htmlFor="settings-media-quota" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Media library size limit (MB)
            </label>
            <NumberInput id="settings-media-quota" {...invalidProps(fieldErrors, 'mediaQuotaMb', 'settings-media-quota')}
              min={0}
              max={1000000}
              value={form.mediaQuotaMb ?? 0}
              onChange={(n) => setForm({ ...form, mediaQuotaMb: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-media-quota" errors={fieldErrors} field="mediaQuotaMb" />
            <p className="mt-1 text-xs text-slate-400">Uploads that would take the media library over this size are refused. 0 means no limit.</p>
            <label htmlFor="settings-trash-retention" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Trash kept for
            </label>
            <select id="settings-trash-retention" {...invalidProps(fieldErrors, 'trashRetentionDays', 'settings-trash-retention')}
              value={form.trashRetentionDays ?? 30}
              onChange={(e) => setForm({ ...form, trashRetentionDays: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={0}>Never delete</option>
            </select>
            <FieldError id="settings-trash-retention" errors={fieldErrors} field="trashRetentionDays" />
            <p className="mt-1 text-xs text-slate-400">Trashed content older than this is deleted for good by the daily purge.</p>
            <h2 className="text-base font-bold text-slate-100 mt-8">Page cache and backups</h2>
            <label htmlFor="settings-page-cache-size" className="block text-sm font-medium text-slate-200 mb-1.5 mt-4">
              Pages kept in the page cache
            </label>
            <NumberInput id="settings-page-cache-size" {...invalidProps(fieldErrors, 'pageCacheMaxEntries', 'settings-page-cache-size')} min={0} max={5000}
              value={form.pageCacheMaxEntries ?? 200}
              onChange={(n) => setForm({ ...form, pageCacheMaxEntries: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-page-cache-size" errors={fieldErrors} field="pageCacheMaxEntries" />
            <p className="mt-1 text-xs text-slate-400">Public pages kept ready in memory (10 to 5000). 0 turns the page cache off. Applies at once.</p>
            <label htmlFor="settings-page-cache-ttl" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Cached pages stay fresh for (minutes)
            </label>
            <NumberInput id="settings-page-cache-ttl" {...invalidProps(fieldErrors, 'pageCacheTtlMinutes', 'settings-page-cache-ttl')} min={1} max={1440}
              value={form.pageCacheTtlMinutes ?? 10}
              onChange={(n) => setForm({ ...form, pageCacheTtlMinutes: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-page-cache-ttl" errors={fieldErrors} field="pageCacheTtlMinutes" />
            <p className="mt-1 text-xs text-slate-400">After this, a page is rendered again. Editing content clears the cache straight away either way.</p>
            <label htmlFor="settings-backup-interval" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Scheduled backup
            </label>
            <select id="settings-backup-interval" {...invalidProps(fieldErrors, 'backupIntervalHours', 'settings-backup-interval')}
              value={form.backupIntervalHours ?? 24}
              onChange={(e) => setForm({ ...form, backupIntervalHours: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={6}>Every 6 hours</option>
              <option value={12}>Every 12 hours</option>
              <option value={24}>Every day</option>
              <option value={72}>Every 3 days</option>
              <option value={168}>Every week</option>
              <option value={0}>Off (by hand only)</option>
            </select>
            <FieldError id="settings-backup-interval" errors={fieldErrors} field="backupIntervalHours" />
            <p className="mt-1 text-xs text-slate-400">Mayo makes a backup by itself this often. Applies without a restart.</p>
            <label htmlFor="settings-backup-retention" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Backups kept
            </label>
            <NumberInput id="settings-backup-retention" {...invalidProps(fieldErrors, 'backupRetentionCount', 'settings-backup-retention')} min={3} max={100}
              value={form.backupRetentionCount ?? 10}
              onChange={(n) => setForm({ ...form, backupRetentionCount: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-backup-retention" errors={fieldErrors} field="backupRetentionCount" />
            <p className="mt-1 text-xs text-slate-400">When a new backup is made, older ones beyond this many are deleted.</p>
            <label htmlFor="settings-backup-age-alert" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Warn when the newest backup is older than
            </label>
            <select id="settings-backup-age-alert" {...invalidProps(fieldErrors, 'backupAgeAlertDays', 'settings-backup-age-alert')}
              value={form.backupAgeAlertDays ?? 7}
              onChange={(e) => setForm({ ...form, backupAgeAlertDays: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={1}>1 day</option>
              <option value={3}>3 days</option>
              <option value={7}>7 days</option>
              <option value={14}>14 days</option>
              <option value={30}>30 days</option>
              <option value={0}>Never warn on age</option>
            </select>
            <FieldError id="settings-backup-age-alert" errors={fieldErrors} field="backupAgeAlertDays" />
            <p className="mt-1 text-xs text-slate-400">Site Health uses this. Having no backup at all still warns.</p>
            <h2 className="text-base font-bold text-slate-100 mt-8">Webhooks and background jobs</h2>
            <label htmlFor="settings-webhook-auto-disable" className="block text-sm font-medium text-slate-200 mb-1.5 mt-4">
              Turn a webhook off after failed deliveries
            </label>
            <select id="settings-webhook-auto-disable" {...invalidProps(fieldErrors, 'webhookAutoDisableAfter', 'settings-webhook-auto-disable')}
              value={form.webhookAutoDisableAfter ?? 10}
              onChange={(e) => setForm({ ...form, webhookAutoDisableAfter: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={5}>5 in a row</option>
              <option value={10}>10 in a row</option>
              <option value={20}>20 in a row</option>
              <option value={0}>Never</option>
            </select>
            <FieldError id="settings-webhook-auto-disable" errors={fieldErrors} field="webhookAutoDisableAfter" />
            <p className="mt-1 text-xs text-slate-400">When a receiver keeps failing, the webhook is turned off and admins get a notice.</p>
            <label htmlFor="settings-jobs-alert-minutes" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Warn when a background job waits longer than (minutes)
            </label>
            <NumberInput id="settings-jobs-alert-minutes" {...invalidProps(fieldErrors, 'jobsOldestPendingAlertMinutes', 'settings-jobs-alert-minutes')}
              min={0}
              max={10080}
              value={form.jobsOldestPendingAlertMinutes ?? 60}
              onChange={(n) => setForm({ ...form, jobsOldestPendingAlertMinutes: n })}
              className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-jobs-alert-minutes" errors={fieldErrors} field="jobsOldestPendingAlertMinutes" />
            <p className="mt-1 text-xs text-slate-400">The background-jobs card warns when the oldest waiting job passes this age. 0 turns the warning off.</p>
            <label htmlFor="settings-job-tries" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Background job tries
            </label>
            <select id="settings-job-tries" {...invalidProps(fieldErrors, 'jobDefaultMaxAttempts', 'settings-job-tries')}
              value={form.jobDefaultMaxAttempts ?? 3}
              onChange={(e) => setForm({ ...form, jobDefaultMaxAttempts: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={1}>1 try (no retry)</option>
              <option value={3}>3 tries</option>
              <option value={5}>5 tries</option>
              <option value={10}>10 tries</option>
            </select>
            <FieldError id="settings-job-tries" errors={fieldErrors} field="jobDefaultMaxAttempts" />
            <p className="mt-1 text-xs text-slate-400">For new background jobs whose caller does not set its own number. Jobs already queued keep theirs.</p>
            <label htmlFor="settings-job-backoff-cap" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Longest wait between job tries
            </label>
            <select id="settings-job-backoff-cap" {...invalidProps(fieldErrors, 'jobRetryBackoffCapSeconds', 'settings-job-backoff-cap')}
              value={form.jobRetryBackoffCapSeconds ?? 60}
              onChange={(e) => setForm({ ...form, jobRetryBackoffCapSeconds: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={30}>30 seconds</option>
              <option value={60}>1 minute</option>
              <option value={300}>5 minutes</option>
              <option value={900}>15 minutes</option>
            </select>
            <FieldError id="settings-job-backoff-cap" errors={fieldErrors} field="jobRetryBackoffCapSeconds" />
            <p className="mt-1 text-xs text-slate-400">The wait doubles after each failed try, up to this longest wait.</p>
            <label htmlFor="settings-job-dead-notice" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Mail admins when a job gives up
            </label>
            <select id="settings-job-dead-notice" {...invalidProps(fieldErrors, 'jobDeadNoticeHours', 'settings-job-dead-notice')}
              value={form.jobDeadNoticeHours ?? 1}
              onChange={(e) => setForm({ ...form, jobDeadNoticeHours: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={1}>At most hourly</option>
              <option value={6}>At most every 6 hours</option>
              <option value={24}>At most daily</option>
              <option value={0}>Never mail</option>
            </select>
            <FieldError id="settings-job-dead-notice" errors={fieldErrors} field="jobDeadNoticeHours" />
            <p className="mt-1 text-xs text-slate-400">One mail per job type in that time, so a failing job cannot flood inboxes.</p>
            <label htmlFor="settings-job-history" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Finished jobs kept for
            </label>
            <select id="settings-job-history" {...invalidProps(fieldErrors, 'jobHistoryRetentionDays', 'settings-job-history')}
              value={form.jobHistoryRetentionDays ?? 7}
              onChange={(e) => setForm({ ...form, jobHistoryRetentionDays: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={180}>180 days</option>
              <option value={0}>Keep forever</option>
            </select>
            <FieldError id="settings-job-history" errors={fieldErrors} field="jobHistoryRetentionDays" />
            <p className="mt-1 text-xs text-slate-400">Finished background jobs stay in Tools as history for this long. Failed jobs are never deleted by this.</p>
            <label htmlFor="settings-job-concurrency" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Background jobs at once
            </label>
            <select id="settings-job-concurrency" {...invalidProps(fieldErrors, 'jobWorkerConcurrency', 'settings-job-concurrency')}
              value={form.jobWorkerConcurrency ?? 1}
              onChange={(e) => setForm({ ...form, jobWorkerConcurrency: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <FieldError id="settings-job-concurrency" errors={fieldErrors} field="jobWorkerConcurrency" />
            <p className="mt-1 text-xs text-slate-400">How many background jobs run at the same time. 1 is safest on a small server.</p>
            <label htmlFor="settings-job-stale" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Stuck job handed back after
            </label>
            <select id="settings-job-stale" {...invalidProps(fieldErrors, 'jobStaleMinutes', 'settings-job-stale')}
              value={form.jobStaleMinutes ?? 15}
              onChange={(e) => setForm({ ...form, jobStaleMinutes: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              {[5, 15, 30, 60].map((n) => <option key={n} value={n}>{n} minutes</option>)}
            </select>
            <FieldError id="settings-job-stale" errors={fieldErrors} field="jobStaleMinutes" />
            <p className="mt-1 text-xs text-slate-400">A job still marked running after this counts as cut off and goes back to the queue.</p>
            <h2 className="text-base font-bold text-slate-100 mt-8">Records and AI</h2>
            <label htmlFor="settings-history-keep" className="block text-sm font-medium text-slate-200 mb-1.5 mt-4">
              Settings history kept
            </label>
            <select id="settings-history-keep" {...invalidProps(fieldErrors, 'settingsHistoryKeep', 'settings-history-keep')}
              value={form.settingsHistoryKeep ?? 20}
              onChange={(e) => setForm({ ...form, settingsHistoryKeep: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={5}>5 entries</option>
              <option value={20}>20 entries</option>
              <option value={50}>50 entries</option>
              <option value={100}>100 entries</option>
            </select>
            <FieldError id="settings-history-keep" errors={fieldErrors} field="settingsHistoryKeep" />
            <p className="mt-1 text-xs text-slate-400">Import, reset and revert entries kept for undo. Lowering this drops the oldest entries at once.</p>
            <label htmlFor="settings-ai-budget" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Monthly AI budget (tokens, 0 = no cap)
            </label>
            <NumberInput id="settings-ai-budget" {...invalidProps(fieldErrors, 'aiMonthlyBudgetTokens', 'settings-ai-budget')}
              min={0}
              value={form.aiMonthlyBudgetTokens ?? 0}
              onChange={(n) => setForm({ ...form, aiMonthlyBudgetTokens: Math.max(0, n) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            />
            <FieldError id="settings-ai-budget" errors={fieldErrors} field="aiMonthlyBudgetTokens" />
            <p className="mt-1 text-xs text-slate-400">Caps the built-in AI assistant per calendar month: it warns at 80% and stops at 100%.</p>
            <label htmlFor="settings-audit-retention" className="block text-sm font-medium text-slate-200 mb-1.5 mt-5">
              Audit log kept for
            </label>
            <select id="settings-audit-retention" {...invalidProps(fieldErrors, 'auditRetentionDays', 'settings-audit-retention')}
              value={form.auditRetentionDays ?? 365}
              onChange={(e) => setForm({ ...form, auditRetentionDays: Number(e.target.value) })}
              className="w-48 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={180}>180 days</option>
              <option value={365}>365 days</option>
              <option value={730}>730 days</option>
              <option value={0}>Keep forever</option>
            </select>
            <FieldError id="settings-audit-retention" errors={fieldErrors} field="auditRetentionDays" />
            <p className="mt-1 text-xs text-slate-400">Older audit entries are deleted by a daily sweep. If the host sets AUDIT_RETENTION_DAYS, that wins over this choice. Preview and purge now in Tools.</p>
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
                <input id="settings-timezone" {...invalidProps(fieldErrors, 'timezone', 'settings-timezone')}
                  type="text"
                  list="settings-timezone-list"
                  value={form.timezone ?? 'UTC'}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                  className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
            <FieldError id="settings-timezone" errors={fieldErrors} field="timezone" />
                <datalist id="settings-timezone-list">
                  {timeZoneNames().map((tz) => <option key={tz} value={tz} />)}
                </datalist>
                <p className="mt-1 text-xs text-slate-400">Start typing and pick from the list. For example UTC, Europe/Berlin or Asia/Kolkata.</p>
              </div>
              <div>
                <label htmlFor="settings-date-format" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Date Format
                </label>
                <input id="settings-date-format" {...invalidProps(fieldErrors, 'dateFormat', 'settings-date-format')}
                  type="text"
                  value={form.dateFormat ?? 'YYYY-MM-DD'}
                  onChange={(e) => setForm({ ...form, dateFormat: e.target.value })}
                  className="w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
            <FieldError id="settings-date-format" errors={fieldErrors} field="dateFormat" />
                <p className="mt-1 text-xs text-slate-400">YYYY MM DD, MMMM (March), D, HH:mm, h:mm A; [text] is kept.</p>
              </div>
            </div>
          </>
        )}

        {/* Beside the button: at the top of a long tab the answer was out of sight. */}
        <div className="pt-2 flex flex-wrap items-center justify-end gap-3">
          {error && (
            <div role="alert" className="flex-1 min-w-[14rem] p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
              {error}
            </div>
          )}
          {savedNotice && (
            <div role="status" className="flex-1 min-w-[14rem] p-3 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Settings saved and applied.</span>
            </div>
          )}
          <BusyButton
            type="submit"
            onClick={(e) => { if (e.currentTarget.form && !e.currentTarget.form.reportValidity()) { e.preventDefault(); return; } return submitOnce(); }}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-white"
            style={brandStyle(form.adminColor)}
          >
            <Save className="w-4 h-4" aria-hidden="true" /> {saving ? 'Saving...' : 'Save Changes'}
          </BusyButton>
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
