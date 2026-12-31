import { brandStyle, plainErrorMessage } from '../ui';
import { confirmDialog, promptDialog } from '../components/Dialog';
import { ScanAdvisoryNote, ScanCleanBadge } from '../components/ScanNotice';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CheckCircle2, Copy, FileStack, FileCode2, Palette, Loader2, Paintbrush, RefreshCw, ShieldAlert, Trash2, Upload, Download } from 'lucide-react';
import { ThemeFileEditor } from './ThemeFileEditor';
import { ThemeVisualEditor } from '../editor/ThemeVisualEditor';
import type { SiteBrandingSettings } from '../types';
import { useHosting } from '../hooks-hosting';
import { BusyButton } from '../components/BusyButton';
import { ListSearch, NoMatches, matchesSearch } from '../components/AdminList';
import { LoadErrorState } from '../components/EmptyState';

interface SecurityReport {
  status: 'safe' | 'warning' | 'blocked';
  scannedFiles: number;
  findings: Array<{ file: string; severity: string; rule: string; message: string }>;
}

interface RiskError {
  message: string;
  code?: string;
  details?: { sha256?: string; findings?: string[] };
}

/** Asks before unsigned compiled code runs on the server, with what the scanner found. */
const confirmRisk = (error: RiskError, confirmText: string) =>
  confirmDialog({
    title: 'Mayo cannot verify this theme',
    message: `${error.message}\n\nFound:\n${(error.details?.findings ?? []).map((f) => `• ${f}`).join('\n')}\n\nContinue only if you built this theme yourself, bought it in the Mayo marketplace, or trust the person who gave it to you.`,
    confirmText,
    danger: true,
  });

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
  unmetRecommends?: Array<{ slug: string; version?: string; reason: 'missing' | 'too-old' }>;
}

interface ThemeBuildStatus {
  running: boolean;
  buildId: string | null;
  builtAt: string | null;
  lastError: string | null;
}

/** "mayo-shop" -> "Mayo Shop" for plain-language messages. */
function prettyName(slug: string): string {
  return slug.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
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
  const [visual, setVisual] = useState<{ slug: string; name: string } | null>(null);
  const [items, setItems] = useState<ThemeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const { capabilities: hosting } = useHosting();
  const buildBlocked = hosting !== null && !hosting.themeBuilding.available;
  const [buildingSlug, setBuildingSlug] = useState<string | null>(null);
  const [buildError, setBuildError] = useState<{ slug: string; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [search, setSearch] = useState('');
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
      // The active theme is always listed first.
      setItems([...json.data.items].sort((a: ThemeItem, b: ThemeItem) => Number(b.isActive) - Number(a.isActive)));
      setLoadFailed(false);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load themes.'));
      setLoadFailed(true);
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
      const send = async (confirmSha256?: string) => {
        const form = new FormData();
        if (confirmSha256) form.append('confirmSha256', confirmSha256);
        form.append('file', file);
        const r = await fetch('/api/v1/themes/upload', { method: 'POST', body: form });
        const body = (await r.json()) as {
          success: boolean;
          data?: { theme?: { name: string; warnings?: string[] } };
          error?: RiskError;
        };
        return { res: r, json: body };
      };
      let { res, json } = await send();
      if (json.error?.code === 'THEME_NEEDS_CONFIRMATION' && json.error.details?.sha256) {
        if (!(await confirmRisk(json.error, 'Install anyway'))) return;
        ({ res, json } = await send(json.error.details.sha256));
      }
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Theme upload failed.');
      }
      const uploaded = json.data?.theme;
      if (uploaded?.warnings?.length) setUploadWarnings({ name: uploaded.name, items: uploaded.warnings });
      await loadThemes();
    } catch (err) {
      setError(plainErrorMessage(err, 'Failed to upload theme ZIP.'));
    } finally {
      setUploading(false);
    }
  };

  const handleDuplicate = async (theme: ThemeItem) => {
    const name = await promptDialog({
      title: `Duplicate "${theme.name}"`,
      message:
        theme.slug === 'default'
          ? 'Mayo Default itself cannot be edited, so this makes a simple starter theme with your menus, posts, comments, search and widgets. Its look is plainer than Mayo Default: change it to your taste, then activate it.'
          : 'Creates an editable copy with its own name. The original is not changed.',
      label: 'Name of the new theme',
      defaultValue: `${theme.name} copy`,
      confirmText: 'Duplicate',
      validate: (v) => {
        if (!v.trim()) return 'Enter a name.';
        if (!/[a-z0-9]/i.test(v)) return 'Use letters or numbers in the name.';
        if (items.some((t) => t.slug === v.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''))) return 'A theme with this name already exists.';
        return null;
      },
    });
    if (!name || !name.trim()) return;
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!slug) {
      setError('Use letters or numbers in the name.');
      return;
    }
    setError(null);
    try {
      const res = await fetch(`/api/v1/themes/${theme.slug}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, name: name.trim() }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Could not duplicate the theme.');
      await loadThemes();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not duplicate the theme.'));
    }
  };

  const handleSampleContent = async (theme: ThemeItem) => {
    setError(null);
    try {
      const url = `/api/v1/themes/${theme.slug}/sample-content`;
      type Plan = { addPages: number; addPosts: number; addTerms: number; addMedia?: number; skipped: string[] };
      const res = await fetch(url);
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string };
        data?: { available: boolean; plan: Plan | null; added: { posts: number; terms: number; media?: number } };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Could not read the sample content.');
      const { available, plan, added } = json.data;
      if (!available || !plan) {
        setError(`"${theme.name}" has no sample content.`);
        return;
      }
      if (added.posts + added.terms + (added.media ?? 0) > 0 && plan.addPages + plan.addPosts + plan.addTerms + (plan.addMedia ?? 0) === 0) {
        const remove = await confirmDialog({
          title: `Remove the sample content of "${theme.name}"?`,
          message: `${added.posts} sample posts and pages, ${added.terms} categories and tags and ${added.media ?? 0} pictures were added. Only those you have not edited are removed.`,
          confirmText: 'Remove sample content',
          danger: true,
        });
        if (!remove) return;
        const del = await fetch(url, { method: 'DELETE' });
        const delJson = (await del.json()) as { success: boolean; error?: { message: string } };
        if (!del.ok || !delJson.success) throw new Error(delJson.error?.message ?? 'Could not remove the sample content.');
        return;
      }
      const ok = await confirmDialog({
        title: `Add sample content of "${theme.name}"?`,
        message: `This adds ${plan.addPosts} posts, ${plan.addPages} pages, ${plan.addTerms} categories and tags and ${plan.addMedia ?? 0} pictures as a published example site, so visitors can see it. Nothing you have is changed${plan.skipped.length ? `; ${plan.skipped.length} items you already have are left as they are` : ''}. You can remove it again here.`,
        confirmText: 'Add sample content',
      });
      if (!ok) return;
      const add = await fetch(url, { method: 'POST' });
      const addJson = (await add.json()) as { success: boolean; error?: { message: string } };
      if (!add.ok || !addJson.success) throw new Error(addJson.error?.message ?? 'Could not add the sample content.');
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not use the sample content.'));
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
    const runsCode = theme?.type === 'astro' || theme?.type === 'astro-ssr';
    const ok = await confirmDialog({
      title: `Activate "${theme?.name ?? slug}"?`,
      message:
        'Your public site switches to this theme right away.' +
        (runsCode ? '\n\nThis theme runs code on your server. Only use themes from people you trust.' : '') +
        (theme?.type === 'astro' ? '\n\nIt is built first, which can take up to a minute.' : ''),
      confirmText: 'Activate',
    });
    if (!ok) return;
    setError(null);
    setBuildError(null);
    if (theme?.type === 'astro') {
      setBuildingSlug(slug);
      startBuildPolling(slug);
    }
    try {
      const send = async (accepted: boolean) => {
        const r = await fetch(`/api/v1/themes/${slug}/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(accepted ? { confirmRisk: true } : {}),
        });
        return { res: r, json: (await r.json()) as { success: boolean; error?: RiskError & { log?: string } } };
      };
      let { res, json } = await send(false);
      if (json.error?.code === 'THEME_NEEDS_CONFIRMATION') {
        if (!(await confirmRisk(json.error, 'Activate anyway'))) return;
        ({ res, json } = await send(true));
      }
      if (!res.ok || !json.success) {
        if (theme?.type === 'astro' && json.error?.code !== 'THEME_BUILD_BUSY') {
          setBuildError({ slug, message: json.error?.log ?? json.error?.message ?? 'Failed to build theme.' });
        } else {
          setError(json.error?.message ?? 'Failed to activate theme.');
        }
        return;
      }
      await loadThemes();
    } catch (err) {
      setError(plainErrorMessage(err, 'Something went wrong. Reload this page to see which theme is active.'));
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
        error?: { code?: string; message: string; log?: string };
      };
      if (json.error?.code === 'THEME_BUILD_BUSY') {
        setError(json.error.message);
        return;
      }
      if (!res.ok || !json.success) {
        setBuildError({ slug, message: json.error?.log ?? json.error?.message ?? 'Failed to rebuild theme.' });
        return;
      }
      await loadThemes();
    } catch (err) {
      setError(plainErrorMessage(err, 'Something went wrong. Reload this page to see which theme is active.'));
    } finally {
      stopPolling();
      setBuildingSlug(null);
    }
  };

  const handleDelete = async (slug: string) => {
    const theme = items.find((t) => t.slug === slug);
    if (!(await confirmDialog({ title: `Delete "${theme?.name ?? slug}"?`, message: 'Its files are removed from this site. This cannot be undone. (Tip: download it first to keep a copy.)', confirmText: 'Delete theme', danger: true }))) return;
    setError(null);
    const res = await fetch(`/api/v1/themes/${slug}`, { method: 'DELETE' });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to delete theme.');
      return;
    }
    await loadThemes();
  };

  const shown = items.filter((t) => matchesSearch(search, t.name, t.slug, t.description));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Paintbrush className="w-6 h-6 text-blue-400" /> Themes
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Upload custom theme packages (a .zip file with a theme.json inside) and switch themes live with zero downtime. Looking for more?{' '}
            <a href="/admin/marketplace" className="underline text-slate-300">Browse themes in the Marketplace</a>.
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
          <span>{uploading ? 'Installing Theme...' : 'Upload Theme (.zip)'}</span>
        </button>
        <a
          href="/api/v1/themes/starter.zip?kind=astro&slug=my-astro-theme"
          download
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 shrink-0"
          title="A working starter theme (Astro) with comments and a README. Edit it, zip it, upload it."
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Download starter theme</span>
        </a>
      </div>

      {error && !(loadFailed && items.length === 0) && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {buildError && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm space-y-2">
          <div className="font-semibold">{items.find((t) => t.slug === buildError.slug)?.name ?? buildError.slug} could not be built. Your site is unchanged.</div>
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
      ) : loadFailed && items.length === 0 ? (
        <LoadErrorState what="themes" detail={error} onRetry={() => void loadThemes()} />
      ) : (
        <>
        {items.length > 5 && <ListSearch value={search} onChange={setSearch} label="Search themes" />}
        {shown.length === 0 && items.length > 0 && <NoMatches onClear={() => setSearch('')} />}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {shown.map((theme) => (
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
                {theme.unmetRecommends?.map((r) => (
                  <p key={r.slug} className="text-xs text-amber-300 mt-1.5">
                    Works best with {prettyName(r.slug)}{r.reason === 'too-old' ? ` ${r.version ?? ''} (your version is older)` : ''}.{' '}
                    <a href={`/admin/marketplace`} className="underline">
                      {r.reason === 'too-old' ? 'Update it' : 'Install it'}
                    </a>
                  </p>
                ))}
                <p className="text-[11px] text-slate-400 mt-2 font-mono">
                  {theme.bundled ? 'Ships with Mayo • ' : ''}by {theme.author}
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
                    <details className="text-[11px]">
                      <summary className="inline-flex items-center gap-1 font-medium px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 cursor-pointer list-none">
                        <ShieldAlert className="w-3 h-3" aria-hidden="true" /> Security warning ({theme.security.findings.length}): show
                      </summary>
                      <ul className="mt-1.5 space-y-1 text-slate-300">
                        {theme.security.findings.map((f) => (
                          <li key={`${f.file}:${f.rule}`}>
                            <span className="font-mono">{f.file}</span>: {f.message}
                          </li>
                        ))}
                        <li className="text-slate-400">
                          A warning is not a block: check that the file does what the theme needs (for example, a form sending data to your own site).
                        </li>
                      </ul>
                    </details>
                  ) : (
                    <ScanCleanBadge />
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
                    {theme.type === 'astro' && buildBlocked && hosting && (
                      <span className="text-xs text-slate-400">
                        {hosting.themeBuilding.reason}{' '}
                        <a href={hosting.docsUrl} target="_blank" rel="noreferrer" className="text-blue-400 underline">Docs</a>
                      </span>
                    )}
                    {theme.type === 'astro' && !buildBlocked && (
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

                <div className="flex items-center gap-1">
                  {canEditFiles && theme.type === 'template' && (
                    <button
                      type="button"
                      onClick={() => setVisual({ slug: theme.slug, name: theme.name })}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      aria-label={`Visual edit ${theme.name}`}
                      title="Visual edit (click and drag on the page)"
                    >
                      <Palette className="w-4 h-4" />
                    </button>
                  )}
                  {canEditFiles && !theme.bundled && (theme.type === 'template' || theme.type === 'astro' || theme.slug === 'default') && (
                    <BusyButton
                      type="button"
                      onClick={async () => {
                        if (theme.slug === 'default') {
                          const copy = await confirmDialog({
                            title: 'Mayo Default cannot be edited directly',
                            message: 'It is part of Mayo, so updates would overwrite your changes. Make an editable copy instead?',
                            confirmText: 'Make an editable copy',
                          });
                          if (copy) void handleDuplicate(theme);
                          return;
                        }
                        setEditing({ slug: theme.slug, name: theme.name, type: theme.type });
                      }}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      aria-label={`Edit files of ${theme.name}`}
                      title="Edit files"
                    >
                      <FileCode2 className="w-4 h-4" />
                    </BusyButton>
                  )}
                  {!theme.bundled && (theme.type === 'template' || theme.type === 'astro' || theme.slug === 'default') && (
                    <BusyButton
                      type="button"
                      onClick={() => handleDuplicate(theme)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      aria-label={`Duplicate ${theme.name}`}
                      title="Duplicate"
                    >
                      <Copy className="w-4 h-4" />
                    </BusyButton>
                  )}
                  {!theme.bundled && theme.slug !== 'default' && (
                    <BusyButton
                      type="button"
                      onClick={() => handleSampleContent(theme)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      aria-label={`Sample content of ${theme.name}`}
                      title="Sample content (add or remove)"
                    >
                      <FileStack className="w-4 h-4" />
                    </BusyButton>
                  )}
                  {theme.slug !== 'default' && !theme.bundled && (
                    <a
                      href={`/api/v1/themes/${theme.slug}/download`}
                      download
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                      aria-label={`Download ${theme.name} as a ZIP`}
                      title="Download (.zip)"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                  )}
                  {theme.slug !== 'default' && !theme.bundled && !theme.isActive && (
                    <BusyButton
                      type="button"
                      onClick={() => handleDelete(theme.slug)}
                      className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                      aria-label={`Delete ${theme.name}`}
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </BusyButton>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        </>
      )}

      {visual && (
        <ThemeVisualEditor
          slug={visual.slug}
          name={visual.name}
          adminColor={settings.adminColor}
          onClose={() => {
            setVisual(null);
            void loadThemes();
          }}
        />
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
