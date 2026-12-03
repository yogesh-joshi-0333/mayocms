import { brandStyle } from '../ui';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CheckCircle2, FileCode2, Loader2, Paintbrush, RefreshCw, ShieldAlert, ShieldCheck, Trash2, Upload, Download } from 'lucide-react';
import { ThemeFileEditor } from './ThemeFileEditor';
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
  type: 'builtin' | 'astro' | 'astro-ssr' | 'template';
  isActive: boolean;
  bundled?: boolean;
  needsBuild?: boolean;
  security?: SecurityReport;
}

interface ThemeBuildStatus {
  running: boolean;
  buildId: string | null;
  builtAt: string | null;
  lastError: string | null;
}

function getTypeBadgeLabel(type: ThemeItem['type']): string {
  switch (type) {
    case 'astro':
      return 'Astro';
    case 'astro-ssr':
      return 'Astro (prebuilt)';
    case 'template':
      return 'HTML';
    case 'builtin':
    default:
      return 'Built-in';
  }
}

interface ThemesViewProps {
  settings: SiteBrandingSettings;
  /** Super-admins get "Edit files" on uploaded themes (the server checks it too). */
  canEditFiles?: boolean;
}

export function ThemesView({ settings, canEditFiles = false }: ThemesViewProps) {
  const [editing, setEditing] = useState<{ slug: string; name: string; type: string } | null>(null);
  const [items, setItems] = useState<ThemeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [buildingSlug, setBuildingSlug] = useState<string | null>(null);
  const [buildError, setBuildError] = useState<{ slug: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadWarnings, setUploadWarnings] = useState<{ name: string; items: string[] } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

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
    setUploadWarnings(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/v1/themes/upload', {
        method: 'POST',
        body: form,
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { theme?: { name: string; warnings?: string[] } };
        error?: { message: string };
      };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Theme upload failed.');
      }
      const uploaded = json.data?.theme;
      if (uploaded?.warnings?.length) setUploadWarnings({ name: uploaded.name, items: uploaded.warnings });
      await loadThemes();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload theme ZIP.');
    } finally {
      setUploading(false);
    }
  };

  const startBuildPolling = useCallback(
    (slug: string) => {
      stopPolling();
      pollTimerRef.current = setInterval(() => {
        void (async () => {
          try {
            const res = await fetch(`/api/v1/themes/${slug}/build`);
            const json = (await res.json()) as { success: boolean; data?: ThemeBuildStatus };
            if (res.ok && json.success && json.data && !json.data.running && json.data.lastError) {
              setBuildError({ slug, message: json.data.lastError });
            }
          } catch {
            // ignore transient polling errors
          }
        })();
      }, 2000);
    },
    [stopPolling]
  );

  const handleActivate = async (slug: string) => {
    const theme = items.find((t) => t.slug === slug);
    if (
      (theme?.type === 'astro' || theme?.type === 'astro-ssr') &&
      !window.confirm(
        `"${theme.name}": This theme runs code on your server. Only install themes from people you trust. Activate it?`
      )
    ) {
      return;
    }
    setError(null);
    setBuildError(null);
    if (theme?.type === 'astro') {
      setBuildingSlug(slug);
      startBuildPolling(slug);
    }
    try {
      const res = await fetch(`/api/v1/themes/${slug}/activate`, { method: 'POST' });
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string; log?: string };
      };
      if (!res.ok || !json.success) {
        if (theme?.type === 'astro') {
          setBuildError({ slug, message: json.error?.log ?? json.error?.message ?? 'Failed to build theme.' });
        } else {
          setError(json.error?.message ?? 'Failed to activate theme.');
        }
        return;
      }
      await loadThemes();
    } finally {
      stopPolling();
      setBuildingSlug(null);
    }
  };

  const handleRebuild = async (slug: string) => {
    setError(null);
    setBuildError(null);
    setBuildingSlug(slug);
    startBuildPolling(slug);
    try {
      const res = await fetch(`/api/v1/themes/${slug}/rebuild`, { method: 'POST' });
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string; log?: string };
      };
      if (!res.ok || !json.success) {
        setBuildError({ slug, message: json.error?.log ?? json.error?.message ?? 'Failed to rebuild theme.' });
        return;
      }
      await loadThemes();
    } finally {
      stopPolling();
      setBuildingSlug(null);
    }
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
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50 shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{uploading ? 'Installing Theme...' : 'Upload Theme (.zip)'}</span>
        </button>
        <a
          href="/api/v1/themes/starter.zip?slug=my-theme"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working HTML starter theme with comments and a README. Edit it, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter theme</span>
        </a>
        <a
          href="/api/v1/themes/starter.zip?kind=astro&slug=my-astro-theme"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working Astro source starter theme. Edit .astro templates, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter Astro theme</span>
        </a>
      </div>

      {error && (
        <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {buildError && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm space-y-2">
          <div className="font-semibold">Build failed for {buildError.slug}</div>
          <pre className="max-h-48 overflow-auto text-xs bg-slate-950/80 p-3 rounded border border-red-500/30 whitespace-pre-wrap">
            {buildError.message}
          </pre>
        </div>
      )}

      {uploadWarnings && (
        <div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-slate-100">
          <div className="flex items-start justify-between gap-3">
            <p className="font-semibold">
              "{uploadWarnings.name}" was installed, but it may not show your content correctly:
            </p>
            <button type="button" onClick={() => setUploadWarnings(null)} className="text-xs text-slate-400 hover:text-slate-100">
              Dismiss
            </button>
          </div>
          <ul className="mt-2 list-disc pl-5 space-y-1 text-xs">
            {uploadWarnings.items.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-400">Fix it with Edit files, or see the theme docs.</p>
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
              className={`rounded-md border p-5 flex flex-col justify-between gap-4 ${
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
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700">
                      {getTypeBadgeLabel(theme.type)}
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
                  slug: {theme.slug} • type: {theme.type} • folder: {theme.bundled ? "ships with Mayo" : `themes/${theme.slug}/`} • by {theme.author}
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(theme.type === 'astro' || theme.type === 'astro-ssr') && (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-red-500/15 text-red-300 border border-red-500/30"
                      title="This theme runs server code in the main Mayo process, without the plugin sandbox."
                    >
                      <ShieldAlert className="w-3 h-3" aria-hidden="true" /> Runs server code (not sandboxed)
                    </span>
                  )}
                  {theme.needsBuild && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      Edited: build to apply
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
                    disabled={buildingSlug !== null}
                    onClick={() => void handleActivate(theme.slug)}
                    className="inline-flex items-center gap-2 px-4 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-60"
                    style={brandStyle(settings.adminColor)}
                  >
                    {buildingSlug === theme.slug && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                    <span>
                      {buildingSlug === theme.slug
                        ? 'Building… (this can take up to a minute)'
                        : 'Activate Theme'}
                    </span>
                  </button>
                ) : (
                  <div className="flex items-center gap-3">
                    <a
                      href="/"
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium text-emerald-400 hover:text-emerald-300"
                    >
                      Preview Live Site &rarr;
                    </a>
                    {theme.type === 'astro' && (
                      <button
                        type="button"
                        disabled={buildingSlug !== null}
                        onClick={() => void handleRebuild(theme.slug)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-60"
                      >
                        {buildingSlug === theme.slug ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {buildingSlug === theme.slug
                            ? 'Building… (this can take up to a minute)'
                            : 'Rebuild'}
                        </span>
                      </button>
                    )}
                  </div>
                )}

                {canEditFiles && !theme.bundled && (theme.type === 'template' || theme.type === 'astro') && (
                  <button
                    type="button"
                    onClick={() => setEditing({ slug: theme.slug, name: theme.name, type: theme.type })}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700"
                  >
                    <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" /> Edit files
                  </button>
                )}

                {theme.slug !== 'default' && !theme.bundled && !theme.isActive && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(theme.slug)}
                    className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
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

      {editing && (
        <ThemeFileEditor
          slug={editing.slug}
          name={editing.name}
          type={editing.type}
          adminColor={settings.adminColor}
          onClose={() => {
            setEditing(null);
            void loadThemes();
          }}
        />
      )}
    </div>
  );
}
