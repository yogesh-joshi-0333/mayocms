import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CheckCircle2, Loader2, Paintbrush, ShieldAlert, ShieldCheck, Trash2, Upload, Download } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface SecurityReport {
  status: 'safe' | 'warning' | 'blocked';
  scannedFiles: number;
  findings: Array<{ file: string; severity: string; rule: string; message: string }>;
}

interface ThemeItem {
  slug: string;
  name: string;
  version: string;
  description: string;
  author: string;
  type: 'builtin' | 'astro-ssr' | 'template';
  isActive: boolean;
  security?: SecurityReport;
}

interface ThemesViewProps {
  settings: SiteBrandingSettings;
}

export function ThemesView({ settings }: ThemesViewProps) {
  const [items, setItems] = useState<ThemeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadThemes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/themes');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: ThemeItem[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load themes.');
      }
      setItems(json.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load themes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThemes();
  }, [loadThemes]);

  const handleUploadZip = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/v1/themes/upload', {
        method: 'POST',
        body: form,
      });
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string };
      };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Theme upload failed.');
      }
      await loadThemes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload theme ZIP.');
    } finally {
      setUploading(false);
    }
  };

  const handleActivate = async (slug: string) => {
    const theme = items.find((t) => t.slug === slug);
    if (
      theme?.type === 'astro-ssr' &&
      !window.confirm(
        `"${theme.name}" runs its own server code inside Mayo, outside the plugin sandbox. ` +
          'It can read and change all site data. Only activate themes from sources you trust. Activate it?'
      )
    ) {
      return;
    }
    setError(null);
    const res = await fetch(`/api/v1/themes/${slug}/activate`, { method: 'POST' });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to activate theme.');
      return;
    }
    await loadThemes();
  };

  const handleDelete = async (slug: string) => {
    setError(null);
    const res = await fetch(`/api/v1/themes/${slug}`, { method: 'DELETE' });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to delete theme.');
      return;
    }
    await loadThemes();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Paintbrush className="w-6 h-6 text-blue-400" /> Themes
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Upload custom theme packages (`.zip` with `theme.json`) and switch themes live with zero downtime.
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
          <span>{uploading ? 'Installing Theme...' : 'Upload Theme (.zip)'}</span>
        </button>
        <a
          href="/api/v1/themes/starter.zip?slug=my-theme"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working starter theme with comments and a README. Edit it, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter theme</span>
        </a>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading themes...
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((theme) => (
            <div
              key={theme.slug}
              className={`rounded-2xl border p-5 flex flex-col justify-between gap-4 ${
                theme.isActive
                  ? 'border-emerald-500/50 bg-emerald-500/5'
                  : 'border-slate-800 bg-slate-900/70'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold text-slate-100">{theme.name}</h2>
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      v{theme.version}
                    </span>
                  </div>
                  {theme.isActive && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
                      <CheckCircle2 className="w-4 h-4" /> Active
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1.5">{theme.description}</p>
                <p className="text-[11px] text-slate-400 mt-2 font-mono">
                  slug: {theme.slug} • type: {theme.type} • folder: themes/{theme.slug}/ • by {theme.author}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {theme.type === 'astro-ssr' && (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30"
                      title="This theme runs server code in the main Mayo process, without the plugin sandbox."
                    >
                      <ShieldAlert className="w-3 h-3" aria-hidden="true" /> Runs server code (not sandboxed)
                    </span>
                  )}
                  {theme.security?.status === 'warning' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      <ShieldAlert className="w-3 h-3" /> Security Warning ({theme.security.findings.length})
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <ShieldCheck className="w-3 h-3" /> Static Scan Passed
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between pt-3 border-t border-slate-800/80">
                {!theme.isActive ? (
                  <button
                    type="button"
                    onClick={() => void handleActivate(theme.slug)}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white"
                    style={brandStyle(settings.primaryColor)}
                  >
                    Activate Theme
                  </button>
                ) : (
                  <a
                    href="/"
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                  >
                    Preview Live Site &rarr;
                  </a>
                )}

                {theme.slug !== 'default' && !theme.isActive && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(theme.slug)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    aria-label={`Delete ${theme.name}`}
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
