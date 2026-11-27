import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Loader2, Plug, Power, ShieldAlert, ShieldCheck, Trash2, Upload } from 'lucide-react';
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

  const handleToggle = async (slug: string) => {
    const res = await fetch(`/api/v1/plugins/${slug}/toggle`, { method: 'POST' });
    if (res.ok) {
      await loadPlugins();
    }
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
          style={{ backgroundColor: settings.primaryColor || '#3b82f6' }}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Installing Plugin...' : 'Upload Plugin (.zip)'}</span>
        </button>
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
                      {plugin.isBuiltin ? 'Built-in · Trusted' : 'VM Sandboxed · No FS/Shell'}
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
                  onClick={() => void handleToggle(plugin.slug)}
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
    </div>
  );
}
