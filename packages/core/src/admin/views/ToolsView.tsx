import { SectionTabs } from '../components/SectionTabs';
import { counted, brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { confirmDialog } from '../components/Dialog';
import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Bot, Database, Download, Loader2, RotateCcw, Search, Trash2, Upload, Wrench } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { JobsCard } from '../components/JobsCard';
import { CacheCard } from '../components/CacheCard';
import { StorageCard } from '../components/StorageCard';
import { OpsCard } from '../components/OpsCard';
import { BrokenLinksCard } from '../components/BrokenLinksCard';
import { FindReplaceCard } from '../components/FindReplaceCard';
import { SiteHealthCard } from '../components/SiteHealthCard';
import { DatabaseDiagnosticsCard } from '../components/DatabaseDiagnosticsCard';
import { SupportBundleCard } from '../components/SupportBundleCard';
import { MaintenanceCard } from '../components/MaintenanceCard';
import { GenericImportCard, importFileProblem } from '../components/GenericImportCard';
import { CapabilityNote, useHosting } from '../hooks-hosting';
import { adminDateTime } from '../admin-dates';

interface ToolsViewProps {
  /** The address query; `?tab=` picks the section. */
  search?: string;
  settings: SiteBrandingSettings;
  /** Download and restore are super-admin only (a backup holds every password hash and secret). */
  isSuperAdmin?: boolean;
}

interface ImportReport {
  importedPosts: number;
  importedPages: number;
  importedTerms: number;
  skipped: number;
  errors: Array<{ item: string; error: string }>;
  preview?: boolean;
  redirects?: number;
  renamed?: number;
  skippedTypes?: Record<string, number>;
  pictures?: number;
  attachments?: number;
  picturesFailed?: Array<{ url: string; error: string }>;
  oldLinks?: number;
  shortcodes?: Record<string, number>;
}

interface ImportState {
  running: boolean;
  done: number;
  total: number;
  report?: ImportReport;
  error?: string;
  interrupted?: boolean;
  finishedAt?: string;
}

const readImportState = async (): Promise<ImportState | null> => {
  const res = await fetch('/api/v1/tools/import/status').catch(() => null);
  return res?.ok ? ((await res.json()) as { data: ImportState }).data : null;
};

const TOOLS_TABS = [
  ['transfer', 'Import & export'],
  ['backups', 'Backups'],
  ['content', 'Content'],
  ['health', 'Site health'],
  ['jobs', 'Background jobs'],
  ['maintenance', 'Maintenance'],
] as const;
export type ToolsTab = (typeof TOOLS_TABS)[number][0];

/** The section named in the address (`/admin/tools?tab=jobs`), so links and a reload open the right one. */
export const toolsTabFrom = (search: string): ToolsTab =>
  TOOLS_TABS.find(([id]) => id === new URLSearchParams(search).get('tab'))?.[0] ?? 'transfer';

export function ToolsView({ settings, isSuperAdmin = false, search = '' }: ToolsViewProps) {
  const [tab, setTab] = useState<ToolsTab>(() => toolsTabFrom(search));
  const selectTab = (id: ToolsTab) => {
    setTab(id);
    window.history.replaceState(window.history.state, '', `/admin/tools?tab=${id}`);
  };
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [previewOnly, setPreviewOnly] = useState(true);
  const [keepLinks, setKeepLinks] = useState(true);
  const [copyPictures, setCopyPictures] = useState(true);
  const [progress, setProgress] = useState<ImportState | null>(null);
  const [lastImport, setLastImport] = useState<ImportState | null>(null);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);

  // MCP Test state
  const [mcpTools, setMcpTools] = useState<Array<{ name: string; description: string }> | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);

  // FTS5 Search Test state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; postType: string; slug: string; title: string; snippet: string }>
  >([]);
  const [searching, setSearching] = useState(false);

  // Database Backup & Restore state
  const [backups, setBackups] = useState<Array<{ fileName: string; sizeBytes: number; createdAt: string }>>([]);
  const [backupSummary, setBackupSummary] = useState<{ count: number; totalBytes: number; newestAt: string | null } | null>(null);
  const [prunePlan, setPrunePlan] = useState<{ candidates: Array<{ fileName: string }>; candidateBytes: number; protected: unknown[] } | null>(null);
  const { capabilities: hosting } = useHosting();
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const [backupsLoaded, setBackupsLoaded] = useState(false);
  const loadBackups = async () => {
    try {
      const res = await fetch('/api/v1/tools/backups');
      const json = (await res.json()) as {
        success: boolean;
        data?: {
          items: Array<{ fileName: string; sizeBytes: number; createdAt: string }>;
          summary?: { count: number; totalBytes: number; newestAt: string | null };
        };
      };
      if (res.ok && json.success && json.data) {
        setBackups(json.data.items);
        setBackupSummary(json.data.summary ?? null);
      } else {
        setBackupError('The backup list could not be loaded. Reload the page to try again.');
      }
    } catch {
      setBackupError('The backup list could not be loaded. Check your connection and reload the page.');
    } finally {
      setBackupsLoaded(true);
    }
  };

  useEffect(() => {
    void readImportState().then(setLastImport);
    void loadBackups();
  }, []);

  const handleCreateBackup = async () => {
    setBackupsLoading(true);
    setBackupError(null);
    setBackupMessage(null);
    try {
      const res = await fetch('/api/v1/tools/backups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const json = (await res.json()) as { success: boolean; data?: { backup: { fileName: string } }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Backup failed.');
      setBackupMessage(`Created backup: ${json.data.backup.fileName}`);
      await loadBackups();
    } catch (err) {
      setBackupError(plainErrorMessage(err, 'Backup failed.'));
    } finally {
      setBackupsLoading(false);
    }
  };

  const handlePrunePreview = async () => {
    setBackupError(null);
    const res = await fetch('/api/v1/tools/backups/prune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keepCount: 10, olderThanDays: 30, dryRun: true }),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as {
      data?: { candidates: Array<{ fileName: string }>; candidateBytes: number; protected: unknown[] };
      error?: { message: string };
    } | null;
    if (res?.ok && json?.data) setPrunePlan(json.data);
    else setBackupError(json?.error?.message ?? 'Cleanup preview failed.');
  };

  const handlePruneApply = async () => {
    if (!prunePlan || prunePlan.candidates.length === 0) return;
    if (
      !(await confirmDialog({
        title: 'Delete old backups?',
        message: `${counted(prunePlan.candidates.length, 'backup')} older than 30 days (keeping the newest 10 and all safety backups) will be deleted. This cannot be undone.`,
        confirmText: 'Delete',
        danger: true,
      }))
    )
      return;
    setBackupsLoading(true);
    const res = await fetch('/api/v1/tools/backups/prune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keepCount: 10, olderThanDays: 30, dryRun: false }),
    }).catch(() => null);
    const json = (await res?.json().catch(() => null)) as {
      data?: { deleted: string[]; bytesFreed: number };
      error?: { message: string };
    } | null;
    setBackupsLoading(false);
    if (res?.ok && json?.data) {
      setBackupMessage(`Deleted ${counted(json.data.deleted.length, 'old backup')}, freed ${(json.data.bytesFreed / 1024).toFixed(1)} KB.`);
      setPrunePlan(null);
      await loadBackups();
    } else {
      setBackupError(json?.error?.message ?? 'Cleanup failed.');
    }
  };

  const handleRestoreBackup = async (fileName: string) => {
    if (!(await confirmDialog({ title: 'Restore this backup?', message: `The whole database is replaced with ${fileName}. A safety backup of the current data is made first.`, confirmText: 'Restore', danger: true }))) return;
    setBackupsLoading(true);
    setBackupError(null);
    setBackupMessage(null);
    try {
      const res = await fetch(`/api/v1/tools/backups/${encodeURIComponent(fileName)}/restore`, { method: 'POST' });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Restore failed.');
      setBackupMessage(`Database restored from ${fileName}.`);
      await loadBackups();
    } catch (err) {
      setBackupError(plainErrorMessage(err, 'Restore failed.'));
    } finally {
      setBackupsLoading(false);
    }
  };

  const handleVerifyBackup = async (fileName: string) => {
    setBackupsLoading(true);
    setBackupError(null);
    setBackupMessage(null);
    try {
      const res = await fetch(`/api/v1/tools/backups/${encodeURIComponent(fileName)}/verify`, { method: 'POST' });
      const json = (await res.json()) as {
        success: boolean;
        data?: { report: { format: string; tables: Record<string, number> } };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'This backup cannot be restored.');
      const tables = Object.keys(json.data.report.tables).length;
      setBackupMessage(`Restore drill passed: ${fileName} can be restored (${json.data.report.format}${tables ? `, ${tables} tables` : ''}). Nothing was changed.`);
    } catch (err) {
      setBackupError(plainErrorMessage(err, 'This backup cannot be restored.'));
    } finally {
      setBackupsLoading(false);
    }
  };

  const handleDeleteBackup = async (fileName: string) => {
    if (
      !(await confirmDialog({
        title: 'Delete this backup?',
        message: `${fileName} is deleted for good. The site itself is not changed, but you can no longer restore from this copy.`,
        confirmText: 'Delete backup',
        danger: true,
      }))
    )
      return;
    setBackupsLoading(true);
    setBackupError(null);
    setBackupMessage(null);
    try {
      const res = await fetch(`/api/v1/tools/backups/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await failureMessage(res, 'The backup could not be deleted. Try again.'));
      setBackupMessage(`Deleted backup: ${fileName}`);
      await loadBackups();
    } catch (err) {
      setBackupError(plainErrorMessage(err, 'The backup could not be deleted. Try again.'));
    } finally {
      setBackupsLoading(false);
    }
  };

  const handleFileImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(importFileProblem([file]));
    setImportReport(null);
    if (importFileProblem([file])) {
      e.target.value = '';
      return;
    }
    setImporting(true);
    setProgress(null);
    const timer = window.setInterval(() => void readImportState().then((s) => s?.running && setProgress(s)), 1000);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('preview', String(previewOnly));
      formData.append('redirects', String(keepLinks));
      formData.append('pictures', String(copyPictures));
      const res = await fetch('/api/v1/tools/import', {
        method: 'POST',
        body: formData,
      });
      if (res.status === 502 || res.status === 504 || res.status === 524) {
        // A proxy stopped waiting, but the import goes on: follow it until it is finished.
        let state = await readImportState();
        while (state?.running && !state.interrupted) {
          await new Promise((r) => setTimeout(r, 2000));
          state = await readImportState();
        }
        if (!state?.report) throw new Error(state?.error ?? 'The connection was lost. Check your posts before you import again.');
        setImportReport(state.report);
        return;
      }
      const json = (await res.json()) as {
        success: boolean;
        data?: ImportReport;
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Import failed.');
      }
      setImportReport(json.data);
    } catch (err) {
      setImportError(plainErrorMessage(err, 'Unable to import file.'));
    } finally {
      window.clearInterval(timer);
      setImporting(false);
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <Wrench className="w-6 h-6 text-blue-400" /> Tools
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Move content in and out, keep backups, and look after the site.
        </p>
      </div>

      <SectionTabs label="Tools sections" tabs={TOOLS_TABS} active={tab} onSelect={selectTab} color={settings.adminColor} />

      {tab === 'transfer' && (
        <>
      <div className="rounded-3xl glass p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Export Site Content</h2>
        <p className="text-sm text-slate-400">
          Download your content as a JSON file, as a WordPress-compatible WXR 1.2 XML file, or as Markdown (one document per post, with frontmatter), to move it to another site.
          The JSON file holds the posts and pages, terms, post types, menus, forms and public settings. It does <strong>not</strong> hold
          media files, comments, authors, custom field values, the links between posts and terms, or the passwords of protected posts
          (those come back as members-only). It is not a backup: for that use <em>Database Backups</em> under Backups.
        </p>
        <div className="flex flex-wrap gap-3">
          <a
            href="/api/v1/tools/export"
            download="mayo-export.json"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-white"
            style={brandStyle(settings.adminColor)}
          >
            <Download className="w-4 h-4" /> Download JSON Export (content only)
          </a>
          <a
            href="/api/v1/tools/export?format=wxr"
            download="mayo-export.wxr.xml"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700"
          >
            <Download className="w-4 h-4" /> Download WXR (.xml)
          </a>
          <a
            href="/api/v1/tools/export?format=markdown"
            download="mayo-export.md"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700"
          >
            <Download className="w-4 h-4" /> Download Markdown (.md)
          </a>
        </div>
      </div>

      <div className="rounded-3xl glass p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Import Content (WordPress WXR / JSON)</h2>
        <p className="text-sm text-slate-400">
          Upload a WordPress eXtended RSS (<code>.xml</code>) export or a Mayo{' '}
          <code>.json</code> backup to import posts, pages, categories, and tags.
        </p>

        <div className="space-y-1 text-sm text-slate-300">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={previewOnly} onChange={(e) => setPreviewOnly(e.target.checked)} />
            Preview only (WordPress files): count what would be imported, change nothing
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={keepLinks} onChange={(e) => setKeepLinks(e.target.checked)} />
            Redirect old WordPress addresses to the new ones
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={copyPictures} onChange={(e) => setCopyPictures(e.target.checked)} />
            Copy pictures from the old site to your Media Library (the old site must still be online)
          </label>
        </div>

        <label style={brandStyle(settings.adminColor)} className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-white cursor-pointer">
          {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{importing ? (progress?.total ? `Importing ${progress.done} of ${progress.total}...` : 'Importing...') : 'Choose WXR (.xml) or JSON File'}</span>
          <input
            type="file"
            accept=".xml,.json,text/xml,application/json"
            onChange={(e) => void handleFileImport(e)}
            disabled={importing}
            className="hidden"
          />
        </label>

        {!importing && lastImport?.interrupted && (
          <div className="p-3 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm">
            The last import stopped before it finished ({lastImport.done} of {lastImport.total || '?'} items).
            Check your posts, then choose the same file again to run it again.
          </div>
        )}

        {importError && (
          <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
            {importError}
          </div>
        )}

        {importReport && (
          <div className="p-4 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-sm text-emerald-200 space-y-1">
            <p className="font-semibold">{importReport.preview ? 'Preview (nothing was changed). Untick "Preview only" and choose the file again to import:' : 'Import completed:'}</p>
            <p>
              Posts: {importReport.importedPosts} · Pages: {importReport.importedPages} · Terms:{' '}
              {importReport.importedTerms} · Skipped: {importReport.skipped}
              {importReport.redirects !== undefined && ` · Redirects: ${importReport.redirects}`}
              {importReport.renamed ? ` · Given a new address: ${importReport.renamed}` : ''}
            </p>
            {importReport.skippedTypes && Object.keys(importReport.skippedTypes).length > 0 && (
              <p className="text-xs">
                Not imported: {Object.entries(importReport.skippedTypes).map(([type, n]) => `${n} ${type}`).join(', ')}
              </p>
            )}
            {importReport.attachments ? <p>Attachments in the file: {importReport.attachments} (only the ones a post uses are copied)</p> : null}
            {importReport.pictures ? <p>{importReport.preview ? `Pictures an import would copy: ${importReport.pictures}` : `Pictures copied: ${importReport.pictures}`}</p> : null}
            {(importReport.picturesFailed?.length ?? 0) > 0 && (
              <details className="text-xs text-amber-300">
                <summary>{importReport.picturesFailed!.length} pictures could not be copied and still load from the old site</summary>
                <ul className="mt-1 space-y-0.5 break-all">
                  {importReport.picturesFailed!.map((p) => <li key={p.url}>{p.url}: {p.error}</li>)}
                </ul>
              </details>
            )}
            {importReport.oldLinks ? <p className="text-xs text-amber-300">{importReport.oldLinks} links still point to the old site, because their page was not in the file.</p> : null}
            {Object.keys(importReport.shortcodes ?? {}).length > 0 && (
              <p className="text-xs text-amber-300">
                Left as text, because they belong to a WordPress plugin: {Object.entries(importReport.shortcodes!).map(([name, n]) => `[${name}] (${n})`).join(', ')}
              </p>
            )}
            {importReport.errors.length > 0 && (
              <p className="text-xs text-amber-300">
                Warnings: {importReport.errors.map((e) => `${e.item}: ${e.error}`).join('; ')}
              </p>
            )}
          </div>
        )}
      </div>

      <GenericImportCard />
      {/* Built-in MCP Server for AI Agents */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Bot className="w-4 h-4 text-purple-400" /> AI & MCP Server (Model Context Protocol)
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Connect Claude, Cursor, or any MCP client using an Application Password (Basic Auth).
            </p>
          </div>
          <button
            type="button"
            disabled={mcpLoading}
            onClick={async () => {
              setMcpLoading(true);
              try {
                const res = await fetch('/api/v1/mcp', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
                });
                const json = (await res.json()) as {
                  result?: { tools?: Array<{ name: string; description: string }> };
                };
                setMcpTools(json.result?.tools ?? []);
              } finally {
                setMcpLoading(false);
              }
            }}
            style={brandStyle(settings.adminColor)} className="px-4 py-2 rounded text-xs font-semibold text-white disabled:opacity-50 shrink-0"
          >
            {mcpLoading ? 'Testing...' : 'Test MCP Tools'}
          </button>
        </div>

        <pre tabIndex={0} role="region" aria-label="Command examples" className="p-3 rounded-md bg-slate-950 border border-slate-800 text-xs text-slate-300 overflow-x-auto font-mono">
{`Endpoint: ${typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/mcp
Auth:     Authorization: Basic base64("username:app_password_token")`}
        </pre>

        {mcpTools && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            {mcpTools.map((t) => (
              <div
                key={t.name}
                className="p-2.5 rounded bg-slate-950/70 border border-slate-800 text-xs"
              >
                <p className="font-mono font-semibold text-purple-300">{t.name}</p>
                <p className="text-slate-400 mt-0.5">{t.description}</p>
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}
      {tab === 'backups' && (
        <>
      <div className="rounded-3xl glass p-6 space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-400" /> Database Backups &amp; Restore
            </h2>
            <p className="text-sm text-slate-400 mt-1">
              Make a copy of the whole site database, download it, or put an earlier copy back. A safety copy is made before every restore.
            </p>
          </div>
          {hosting && !hosting.localBackups.available ? (
            <CapabilityNote cap={hosting.localBackups} docsUrl={hosting.docsUrl} />
          ) : (
          <button
            type="button"
            disabled={backupsLoading}
            onClick={() => void handleCreateBackup()}
            style={brandStyle(settings.adminColor)} className="inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          >
            {backupsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
            Create Backup Now
          </button>
          )}
        </div>

        {backupMessage && (
          <div role="status" className="p-3 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
            {backupMessage}
          </div>
        )}
        {backupError && (
          <div role="alert" className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
            {backupError}
          </div>
        )}

        {backupSummary && backupSummary.count > 0 && (
          <p className="text-xs text-slate-400">
            {counted(backupSummary.count, 'backup')}, {(backupSummary.totalBytes / 1024 / 1024).toFixed(1)} MB in total
            {backupSummary.newestAt ? ` · newest ${adminDateTime(backupSummary.newestAt)}` : ''}.
          </p>
        )}
        {isSuperAdmin && backups.length > 10 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={backupsLoading}
              onClick={() => void handlePrunePreview()}
              className="px-3 py-1.5 rounded-full bg-slate-800 text-slate-100 font-semibold disabled:opacity-50"
            >
              Preview old-backup cleanup
            </button>
            {prunePlan && (
              <span className="text-slate-300">
                {prunePlan.candidates.length === 0
                  ? 'Nothing to delete: everything is recent, among the newest 10, or protected.'
                  : `${counted(prunePlan.candidates.length, 'backup')} older than 30 days can go (${(prunePlan.candidateBytes / 1024).toFixed(1)} KB); ${counted(prunePlan.protected.length, 'safety backup')} kept.`}
              </span>
            )}
            {prunePlan && prunePlan.candidates.length > 0 && (
              <button
                type="button"
                disabled={backupsLoading}
                onClick={() => void handlePruneApply()}
                className="px-3 py-1.5 rounded-full bg-red-600/20 text-red-300 font-semibold disabled:opacity-50"
              >
                Delete those backups
              </button>
            )}
          </div>
        )}

        {backups.length === 0 ? (
          backupsLoaded && !backupError ? (
            <p className="text-xs text-slate-400">No backups yet. Create one with the button above so you can put the site back if something goes wrong.</p>
          ) : null
        ) : (
          <div className="divide-y divide-slate-800 rounded-md border border-slate-800 overflow-hidden">
            {backups.map((b) => (
              <div key={b.fileName} className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-950/60 text-xs">
                <div>
                  <p className="font-mono text-slate-200">{b.fileName}</p>
                  <p className="text-slate-400">
                    {(b.sizeBytes / 1024).toFixed(1)} KB · {adminDateTime(b.createdAt)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {isSuperAdmin && (
                  <>
                  <a
                    href={`/api/v1/tools/backups/${encodeURIComponent(b.fileName)}/download`}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" /> Download
                  </a>
                  <button
                    type="button"
                    disabled={backupsLoading}
                    onClick={() => void handleVerifyBackup(b.fileName)}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 inline-flex items-center gap-1"
                    title="Check this backup can be restored, without changing anything"
                  >
                    Verify
                  </button>
                  <button
                    type="button"
                    disabled={backupsLoading}
                    onClick={() => void handleRestoreBackup(b.fileName)}
                    className="px-2.5 py-1.5 rounded bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Restore
                  </button>
                  </>
                  )}
                  <button
                    type="button"
                    disabled={backupsLoading}
                    onClick={() => void handleDeleteBackup(b.fileName)}
                    className="px-2 py-1.5 rounded bg-red-600/20 hover:bg-red-600/30 text-red-300"
                    aria-label={`Delete backup ${b.fileName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}
      {tab === 'content' && (
        <>
      <FindReplaceCard />
      <BrokenLinksCard />
      {/* SQLite FTS5 Full-Text Search Inspector */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Search className="w-4 h-4 text-sky-400" /> Try the site search
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            See what visitors find: published, public posts and pages, best match first.
          </p>
        </div>

        <form
          onSubmit={async (e: FormEvent) => {
            e.preventDefault();
            if (!searchQuery.trim()) return;
            setSearching(true);
            try {
              const res = await fetch(`/api/v1/search?q=${encodeURIComponent(searchQuery.trim())}`);
              const json = (await res.json()) as {
                data?: {
                  items: Array<{
                    id: string;
                    postType: string;
                    slug: string;
                    title: string;
                    snippet: string;
                  }>;
                };
              };
              setSearchResults(json.data?.items ?? []);
              setSearchNote(!res.ok || !json.data ? 'The search did not work. Try again.' : json.data.items.length === 0 ? 'Nothing found.' : null);
            } catch {
              setSearchNote('The search did not work. Check your connection and try again.');
            } finally {
              setSearching(false);
            }
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            aria-label="Search published content"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search published content..."
            className="flex-1 px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={searching}
            style={brandStyle(settings.adminColor)} className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          >
            {searching ? 'Searching...' : 'Search'}
          </button>
        </form>

        {searchNote && <p role="status" className="text-sm text-slate-300">{searchNote}</p>}
        {searchResults.length > 0 && (
          <div className="space-y-2">
            {searchResults.map((hit) => (
              <div
                key={hit.id}
                className="p-3 rounded bg-slate-950/70 border border-slate-800 text-xs"
              >
                <p className="font-semibold text-slate-100">
                  {hit.title}{' '}
                  <span className="font-mono text-slate-400">
                    ({hit.postType}/{hit.slug})
                  </span>
                </p>
                {/* The server HTML-escapes the snippet and only adds <mark> around matches (search-service renderSnippet). */}
                {hit.snippet && <p className="text-slate-400 mt-1" dangerouslySetInnerHTML={{ __html: hit.snippet }} />}
              </div>
            ))}
          </div>
        )}
      </div>
        </>
      )}
      {tab === 'health' && (
        <>
      <SiteHealthCard />
      <SupportBundleCard />
      <StorageCard />
      <CacheCard />
      <DatabaseDiagnosticsCard />
        </>
      )}
      {tab === 'jobs' && <JobsCard />}
      {tab === 'maintenance' && (
        <>
      <MaintenanceCard />
      <OpsCard timezone={settings.timezone} />
        </>
      )}
    </div>
  );
}
