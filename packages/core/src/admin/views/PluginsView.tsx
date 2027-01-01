import { NumberInput } from '../components/NumberInput';
import { confirmDialog } from '../components/Dialog';
import { ScanAdvisoryNote } from '../components/ScanNotice';
import { brandStyle, plainErrorMessage } from '../ui';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Loader2, Plug, Power, Settings, ShieldAlert, ShieldCheck, Trash2, Upload, Download, X } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { PluginDiagnosticsDialog } from '../components/PluginDiagnosticsDialog';
import { BusyButton } from '../components/BusyButton';
import { ListSearch, NoMatches, matchesSearch } from '../components/AdminList';
import { LoadErrorState } from '../components/EmptyState';
import { ModalKeys } from '../components/ModalKeys';

interface SecurityReport {
  status: 'safe' | 'warning' | 'blocked';
  scannedFiles: number;
  findings: Array<{ file: string; severity: string; rule: string; message: string }>;
}

interface PluginSettingField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'password';
  options?: string[];
  default?: string | number | boolean;
  min?: number;
  max?: number;
  maxLength?: number;
}

interface PluginItem {
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  isBuiltin: boolean;
  isActive: boolean;
  sandboxed?: boolean;
  permissions?: string[];
  permissionDescriptions?: Array<{ permission: string; description: string }>;
  security?: SecurityReport;
  settings?: PluginSettingField[];
  /** Database models this plugin owns (plugin.json "models"). */
  dataModels?: string[];
  /** Post types and taxonomies this plugin created. */
  dataContent?: string[];
  /** What deleting does with the plugin's data: the admin is asked, or the plugin decides. */
  uninstallPolicy?: 'ask' | 'keep' | 'drop';
  /** What activating it creates besides permissions (consent screen v2). */
  declarations?: Array<{ kind: string; title: string; items: string[] }>;
  failureCount?: number;
  /** Why the plugin was switched off (it asks for more permissions than were approved). */
  notice?: string | null;
}

interface PluginsViewProps {
  settings: SiteBrandingSettings;
}

const NETWORK_ERROR = 'Could not reach the server. Check your connection and try again.';

export function PluginsView({ settings }: PluginsViewProps) {
  const [items, setItems] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [consentPlugin, setConsentPlugin] = useState<PluginItem | null>(null);
  const [settingsPlugin, setSettingsPlugin] = useState<PluginItem | null>(null);
  const [diagnosticsPlugin, setDiagnosticsPlugin] = useState<PluginItem | null>(null);
  const [settingsFields, setSettingsFields] = useState<PluginSettingField[]>([]);
  const [passwordsSet, setPasswordsSet] = useState<string[]>([]);
  const [settingsValues, setSettingsValues] = useState<Record<string, string | number | boolean>>({});
  const [savingSettings, setSavingSettings] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/plugins');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: PluginItem[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load plugins.');
      }
      setItems(json.data.items);
      setLoadFailed(false);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load plugins.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const handleToggle = async (plugin: PluginItem, approvedPermissions?: string[], confirmDataChanges = false, confirmMigrations = false) => {
    if (!plugin.isActive && !plugin.isBuiltin && approvedPermissions === undefined) {
      setConsentPlugin(plugin);
      return;
    }
    setError(null);
    const res = await fetch(`/api/v1/plugins/${plugin.slug}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grantedPermissions: approvedPermissions ?? plugin.permissions ?? [],
        ...(confirmDataChanges ? { confirmDataChanges: true } : {}),
        ...(confirmMigrations ? { confirmMigrations: true } : {}),
      }),
    }).catch(() => null);
    if (!res) {
      setError(NETWORK_ERROR);
      return;
    }
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: { pending?: string[] } } };
      // The new version changes its own tables in ways that can delete records: ask, then retry.
      if (json.error?.code === 'DATA_CHANGE_CONFIRMATION' && !confirmDataChanges) {
        const ok = await confirmDialog({
          title: 'This update can delete data',
          message: `${(json.error.details?.pending ?? []).join('\n')}\n\nA full backup is taken first. Apply these changes?`,
          confirmText: 'Apply and activate',
          danger: true,
        });
        if (ok) await handleToggle(plugin, approvedPermissions, true, confirmMigrations);
        return;
      }
      // A declared data-migration step can delete or rewrite data: ask, then retry.
      if (json.error?.code === 'PLUGIN_MIGRATION_CONFIRM_REQUIRED' && !confirmMigrations) {
        const ok = await confirmDialog({
          title: 'This update runs a data migration',
          message: `${json.error.message ?? ''}\n\nRun it and activate?`,
          confirmText: 'Run migration and activate',
          danger: true,
        });
        if (ok) await handleToggle(plugin, approvedPermissions, confirmDataChanges, true);
        return;
      }
      setError(json.error?.message ?? 'Failed to toggle plugin.');
      return;
    }
    const done = (await res.json().catch(() => ({}))) as { data?: { warning?: string } };
    setConsentPlugin(null);
    await loadPlugins();
    // Shown after the reload, which clears the message area.
    if (done.data?.warning) setError(done.data.warning);
    // Plugins add sidebar menus, models and roles: let the admin shell reload them.
    window.dispatchEvent(new Event('mayo:plugins-changed'));
  };

  const handleUploadZip = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/v1/plugins/upload', {
        method: 'POST',
        body: form,
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Plugin upload failed.');
      }
      await loadPlugins();
    } catch (err) {
      setError(plainErrorMessage(err, 'Failed to upload plugin ZIP.'));
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (plugin: PluginItem) => {
    const ok = await confirmDialog({
      title: `Delete ${plugin.name}?`,
      message:
        plugin.uninstallPolicy === 'drop'
          ? 'The plugin files and all its data are removed. This cannot be undone.'
          : plugin.uninstallPolicy === 'keep'
            ? 'The plugin files are removed. Its data is kept, and found again if you upload it later.'
            : 'The plugin files are removed. You can upload it again later.',
      confirmText: 'Delete plugin',
      danger: true,
    });
    if (!ok) return;
    const models = [...(plugin.dataModels ?? []), ...(plugin.dataContent ?? [])];
    // Its own tables are kept unless the admin explicitly chooses to delete them too.
    // A plugin can decide for itself: "keep" never deletes its data, "drop" always does; the server enforces it.
    const policy = plugin.uninstallPolicy ?? 'ask';
    const deleteData =
      policy === 'drop' ||
      (policy === 'ask' &&
      (await confirmDialog({
        title: 'Also delete its data?',
        message: `${plugin.name} may keep ${models.length > 0 ? `records in: ${models.join(', ')}, and ` : ''}its secrets, options, stored values and private files. Keep them to find them again if you reinstall, or delete them for good (${models.length > 0 ? 'a full backup is taken first' : 'this cannot be undone'}).`,
        confirmText: 'Delete data too',
        cancelText: 'Keep data',
        danger: true,
      })));
    setError(null);
    const res = await fetch(`/api/v1/plugins/${plugin.slug}${deleteData ? '?deleteData=true' : ''}`, { method: 'DELETE' }).catch(() => null);
    if (!res) {
      setError(NETWORK_ERROR);
      return;
    }
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      setError(json.error?.message ?? 'Failed to delete plugin.');
      return;
    }
    const done = (await res.json().catch(() => ({}))) as { data?: { note?: string } };
    await loadPlugins();
    if (done.data?.note) setError(`Plugin deleted. ${done.data.note}`);
    window.dispatchEvent(new Event('mayo:plugins-changed'));
  };

  const openSettings = async (plugin: PluginItem) => {
    setError(null);
    const res = await fetch(`/api/v1/plugins/${plugin.slug}/settings`).catch(() => null);
    if (!res) {
      setError(NETWORK_ERROR);
      return;
    }
    const json = (await res.json().catch(() => ({}))) as {
      success: boolean;
      data?: { fields: PluginSettingField[]; values: Record<string, string | number | boolean>; passwordsSet?: string[] };
      error?: { message: string };
    };
    if (!res.ok || !json.success || !json.data) {
      setError(json.error?.message ?? 'Failed to load plugin settings.');
      return;
    }
    setSettingsFields(json.data.fields);
    setSettingsValues(json.data.values);
    setPasswordsSet(json.data.passwordsSet ?? []);
    setSettingsPlugin(plugin);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsPlugin) return;
    setSavingSettings(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/plugins/${settingsPlugin.slug}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settingsValues),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to save plugin settings.');
      }
      setSettingsPlugin(null);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to save plugin settings.'));
    } finally {
      setSavingSettings(false);
    }
  };

  const shown = items.filter((p) => matchesSearch(search, p.name, p.slug, p.description));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Plug className="w-6 h-6 text-blue-400" /> Plugins & Extensions
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Upload custom JavaScript plugin packages (a .zip file with a plugin.json inside) and toggle them live.
          </p>
          <ScanAdvisoryNote />
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          onChange={(e) => void handleUploadZip(e)}
          className="hidden"
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50 shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Installing Plugin...' : 'Upload Plugin (.zip)'}</span>
        </button>
        <a
          href="/api/v1/plugins/starter.zip?slug=my-plugin"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working starter plugin with comments and a README. Edit it, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter plugin</span>
        </a>
      </div>

      {error && !(loadFailed && items.length === 0) && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Scanning plugins...
        </div>
      ) : loadFailed && items.length === 0 ? (
        <LoadErrorState what="plugins" detail={error} onRetry={() => void loadPlugins()} />
      ) : (
        <div className="space-y-3">
          {items.length > 5 && <ListSearch value={search} onChange={setSearch} label="Search plugins" />}
          {shown.length === 0 && items.length > 0 && <NoMatches onClear={() => setSearch('')} />}
          {shown.map((plugin) => (
            <div
              key={plugin.slug}
              className="rounded-3xl glass p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-bold text-slate-100">{plugin.name}</h2>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    v{plugin.version}
                  </span>
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                      plugin.isActive
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {plugin.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1">{plugin.description}</p>
                {plugin.notice && !plugin.isActive && (
                  <p role="alert" className="text-xs text-amber-300 mt-1">{plugin.notice}</p>
                )}
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  {plugin.security?.status === 'warning' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      <ShieldAlert className="w-3 h-3" /> Warning ({plugin.security.findings.length})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <ShieldCheck className="w-3 h-3" />{' '}
                      {plugin.isBuiltin ? 'Built-in · Trusted' : 'Process Sandboxed · Node Permissions'}
                    </span>
                  )}
                  {(plugin.permissions ?? []).map((perm) => (
                    <span
                      key={perm}
                      className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300"
                    >
                      {perm}
                    </span>
                  ))}
                  {!plugin.isBuiltin && (
                    <span
                      className={`text-[11px] font-medium px-2 py-0.5 rounded ${
                        (plugin.failureCount ?? 0) > 0
                          ? 'bg-red-500/15 text-red-300 border border-red-500/30'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      Failures: {plugin.failureCount ?? 0}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {plugin.permissions?.includes('admin:page') && (plugin.settings?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => void openSettings(plugin)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Settings</span>
                  </button>
                )}
                {!plugin.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => setDiagnosticsPlugin(plugin)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100"
                  >
                    <span>Diagnostics</span>
                  </button>
                )}
                <BusyButton
                  type="button"
                  onClick={() => handleToggle(plugin)}
                  aria-label={`${plugin.isActive ? 'Deactivate' : 'Activate'} ${plugin.name}`}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-xs font-semibold text-white"
                  style={plugin.isActive ? { backgroundColor: '#3f3f46', color: '#ffffff' } : brandStyle(settings.adminColor)}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{plugin.isActive ? 'Deactivate' : 'Activate'}</span>
                </BusyButton>
                {!plugin.isBuiltin && (
                  <BusyButton
                    type="button"
                    onClick={() => handleDelete(plugin)}
                    className="p-2 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${plugin.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </BusyButton>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {consentPlugin && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
          {/* A long list scrolls inside the dialog; the title and the buttons stay on the screen. */}
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="consent-title"
            className="max-w-md w-full max-h-full flex flex-col rounded-3xl glass-strong p-6 shadow-2xl gap-4"
          >
            <ModalKeys onClose={() => setConsentPlugin(null)} error={error} />
            <h2 id="consent-title" className="text-lg font-bold text-slate-100">
              Approve Permissions for {consentPlugin.name}
            </h2>
            <p className="text-xs text-slate-400">
              This third-party plugin runs in an isolated process and requests the following
              capabilities:
            </p>
            <div className="min-h-0 overflow-y-auto space-y-4" tabIndex={0} role="group" aria-label="Requested permissions">
            {(consentPlugin.permissionDescriptions ?? []).length === 0 ? (
              <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded p-3">
                No special permissions requested.
              </p>
            ) : (
              <ul className="space-y-2 text-xs text-slate-200">
                {(consentPlugin.permissionDescriptions ?? []).map((item) => (
                  <li
                    key={item.permission}
                    className="p-2.5 rounded bg-slate-950 border border-slate-800"
                  >
                    <p className="font-mono text-blue-300">{item.permission}</p>
                    <p className="text-slate-400 mt-0.5">{item.description}</p>
                  </li>
                ))}
              </ul>
            )}
            {(consentPlugin.declarations ?? []).map((d) => (
              <div key={d.kind} className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-200">{d.title}</p>
                <ul className="space-y-1 text-xs text-slate-300">
                  {d.items.map((item) => (
                    <li key={item} className="p-2 rounded bg-slate-950 border border-slate-800 break-words">{item}</li>
                  ))}
                </ul>
              </div>
            ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                data-autofocus
                onClick={() => setConsentPlugin(null)}
                className="px-4 py-2 rounded text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <BusyButton
                type="button"
                onClick={() => handleToggle(consentPlugin, consentPlugin.permissions ?? [])}
                className="px-4 py-2 rounded text-xs font-semibold text-white"
                style={brandStyle(settings.adminColor)}
              >
                Approve &amp; Activate
              </BusyButton>
            </div>
          </div>
        </div>
      )}

      {diagnosticsPlugin && (
        <PluginDiagnosticsDialog slug={diagnosticsPlugin.slug} name={diagnosticsPlugin.name} onClose={() => setDiagnosticsPlugin(null)} />
      )}

      {settingsPlugin && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4 overflow-y-auto">
          <div role="dialog" aria-modal="true" aria-labelledby="plugin-settings-title" className="max-w-lg w-full rounded-3xl glass-strong p-6 shadow-2xl space-y-4 my-8">
            <ModalKeys onClose={() => setSettingsPlugin(null)} error={error} />
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <h2 id="plugin-settings-title" className="text-lg font-bold text-slate-100">{settingsPlugin.name} — Settings</h2>
              <button
                type="button"
                onClick={() => setSettingsPlugin(null)}
                aria-label="Close plugin settings"
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-4">
              {settingsFields.map((field) => {
                const inputId = `plugin-setting-${field.key}`;
                const val = settingsValues[field.key];
                return (
                  <div key={field.key}>
                    {field.type !== 'boolean' && (
                      <label htmlFor={inputId} className="block text-sm font-medium text-slate-200 mb-1">
                        {field.label}
                      </label>
                    )}
                    {field.type === 'text' && (
                      <input
                        id={inputId}
                        type="text"
                        value={String(val ?? '')}
                        maxLength={field.maxLength}
                        onChange={(e) => setSettingsValues({ ...settingsValues, [field.key]: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                      />
                    )}
                    {field.type === 'password' && (
                      <input
                        id={inputId}
                        type="password"
                        autoComplete="new-password"
                        placeholder={passwordsSet.includes(field.key) ? 'Saved. Type to replace it.' : ''}
                        value={String(val ?? '')}
                        maxLength={field.maxLength}
                        onChange={(e) => setSettingsValues({ ...settingsValues, [field.key]: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                      />
                    )}
                    {field.type === 'textarea' && (
                      <textarea
                        id={inputId}
                        rows={3}
                        value={String(val ?? '')}
                        maxLength={field.maxLength}
                        onChange={(e) => setSettingsValues({ ...settingsValues, [field.key]: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                      />
                    )}
                    {field.type === 'number' && (
                      <NumberInput
                        id={inputId}
                        value={Number(val ?? 0)}
                        min={field.min}
                        max={field.max}
                        onChange={(n) => setSettingsValues({ ...settingsValues, [field.key]: n })}
                        className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                      />
                    )}
                    {field.type === 'boolean' && (
                      <label htmlFor={inputId} className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
                        <input
                          id={inputId}
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => setSettingsValues({ ...settingsValues, [field.key]: e.target.checked })}
                        />
                        <span>{field.label}</span>
                      </label>
                    )}
                    {field.type === 'select' && (
                      <select
                        id={inputId}
                        value={String(val ?? '')}
                        onChange={(e) => setSettingsValues({ ...settingsValues, [field.key]: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                      >
                        {(field.options ?? []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSettingsPlugin(null)}
                  className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.adminColor)}
                >
                  {savingSettings ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
