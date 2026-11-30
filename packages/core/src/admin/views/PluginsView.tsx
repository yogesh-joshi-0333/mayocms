import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Loader2, Plug, Power, ShieldAlert, ShieldCheck, Trash2, Upload, Download } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface SecurityReport {
  status: 'safe' | 'warning' | 'blocked';
  scannedFiles: number;
  findings: Array<{ file: string; severity: string; rule: string; message: string }>;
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
}

interface PluginsViewProps {
  settings: SiteBrandingSettings;
}

export function PluginsView({ settings }: PluginsViewProps) {
  const [items, setItems] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consentPlugin, setConsentPlugin] = useState<PluginItem | null>(null);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load plugins.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const handleToggle = async (plugin: PluginItem, approvedPermissions?: string[]) => {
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
      }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      setError(json.error?.message ?? 'Failed to toggle plugin.');
      return;
    }
    setConsentPlugin(null);
    await loadPlugins();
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
      setError(err instanceof Error ? err.message : 'Failed to upload plugin ZIP.');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (slug: string) => {
    const res = await fetch(`/api/v1/plugins/${slug}`, { method: 'DELETE' });
    if (res.ok) {
      await loadPlugins();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Plug className="w-6 h-6 text-blue-400" /> Plugins & Extensions
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Upload custom JavaScript plugin packages (`.zip` with `plugin.json`) and toggle them live.
          </p>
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
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white disabled:opacity-50 shrink-0"
          style={brandStyle(settings.primaryColor)}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Installing Plugin...' : 'Upload Plugin (.zip)'}</span>
        </button>
        <a
          href="/api/v1/plugins/starter.zip?slug=my-plugin"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working starter plugin with comments and a README. Edit it, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter plugin</span>
        </a>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Scanning plugins...
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((plugin) => (
            <div
              key={plugin.slug}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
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
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleToggle(plugin)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white"
                  style={{
                    backgroundColor: plugin.isActive
                      ? '#334155'
                      : settings.primaryColor || '#3b82f6',
                  }}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{plugin.isActive ? 'Deactivate' : 'Activate'}</span>
                </button>
                {!plugin.isBuiltin && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(plugin.slug)}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${plugin.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {consentPlugin && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl space-y-4">
            <h2 className="text-lg font-bold text-slate-100">
              Approve Permissions for {consentPlugin.name}
            </h2>
            <p className="text-xs text-slate-400">
              This third-party plugin runs in an isolated process and requests the following
              capabilities:
            </p>
            {(consentPlugin.permissionDescriptions ?? []).length === 0 ? (
              <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3">
                No special permissions requested.
              </p>
            ) : (
              <ul className="space-y-2 text-xs text-slate-200">
                {(consentPlugin.permissionDescriptions ?? []).map((item) => (
                  <li
                    key={item.permission}
                    className="p-2.5 rounded-lg bg-slate-950 border border-slate-800"
                  >
                    <p className="font-mono text-blue-300">{item.permission}</p>
                    <p className="text-slate-400 mt-0.5">{item.description}</p>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConsentPlugin(null)}
                className="px-4 py-2 rounded-lg text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleToggle(consentPlugin, consentPlugin.permissions ?? [])}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-white"
                style={brandStyle(settings.primaryColor)}
              >
                Approve &amp; Activate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
