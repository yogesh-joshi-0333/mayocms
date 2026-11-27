import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Bot, Download, Loader2, Search, Upload, Wrench } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface ToolsViewProps {
  settings: SiteBrandingSettings;
}

interface ImportReport {
  importedPosts: number;
  importedPages: number;
  importedTerms: number;
  skipped: number;
  errors: Array<{ item: string; error: string }>;
}

export function ToolsView({ settings }: ToolsViewProps) {
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);

  // MCP Test state
  const [mcpTools, setMcpTools] = useState<Array<{ name: string; description: string }> | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);

  // FTS5 Search Test state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{ id: string; postTypeSlug: string; slug: string; title: string; snippet: string }>
  >([]);
  const [searching, setSearching] = useState(false);

  const handleFileImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportError(null);
    setImportReport(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/v1/tools/import', {
        method: 'POST',
        body: formData,
      });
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
      setImportError(err instanceof Error ? err.message : 'Unable to import file.');
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <Wrench className="w-6 h-6 text-blue-400" /> Tools & Import / Export
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Export your site backup or import content from WordPress WXR (.xml) and Astro-Press (.json).
        </p>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Export Site Content (JSON)</h2>
        <p className="text-sm text-slate-400">
          Download a portable JSON backup containing all published & draft posts, custom fields,
          categories, tags, navigation menus, and forms.
        </p>
        <a
          href="/api/v1/tools/export"
          download="astro-press-export.json"
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white"
          style={{ backgroundColor: settings.primaryColor || '#3b82f6' }}
        >
          <Download className="w-4 h-4" /> Download Export File
        </a>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Import Content (WordPress WXR / JSON)</h2>
        <p className="text-sm text-slate-400">
          Upload a WordPress eXtended RSS (<code>.xml</code>) export or an Astro-Press{' '}
          <code>.json</code> backup to import posts, pages, categories, and tags.
        </p>

        <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-500 cursor-pointer">
          {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
          <span>{importing ? 'Importing...' : 'Choose WXR (.xml) or JSON File'}</span>
          <input
            type="file"
            accept=".xml,.json,text/xml,application/json"
            onChange={(e) => void handleFileImport(e)}
            disabled={importing}
            className="hidden"
          />
        </label>

        {importError && (
          <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
            {importError}
          </div>
        )}

        {importReport && (
          <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-sm text-emerald-200 space-y-1">
            <p className="font-semibold">Import completed:</p>
            <p>
              Posts: {importReport.importedPosts} · Pages: {importReport.importedPages} · Terms:{' '}
              {importReport.importedTerms} · Skipped: {importReport.skipped}
            </p>
            {importReport.errors.length > 0 && (
              <p className="text-xs text-amber-300">
                Warnings: {importReport.errors.map((e) => `${e.item}: ${e.error}`).join('; ')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Built-in MCP Server for AI Agents */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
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
            className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-purple-600 hover:bg-purple-500 disabled:opacity-50 shrink-0"
          >
            {mcpLoading ? 'Testing...' : 'Test MCP Tools'}
          </button>
        </div>

        <pre className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300 overflow-x-auto font-mono">
{`Endpoint: ${typeof window !== 'undefined' ? window.location.origin : ''}/api/v1/mcp
Auth:     Authorization: Basic base64("username:app_password_token")`}
        </pre>

        {mcpTools && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            {mcpTools.map((t) => (
              <div
                key={t.name}
                className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
              >
                <p className="font-mono font-semibold text-purple-300">{t.name}</p>
                <p className="text-slate-400 mt-0.5">{t.description}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SQLite FTS5 Full-Text Search Inspector */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Search className="w-4 h-4 text-sky-400" /> Full-Text Search (SQLite FTS5)
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Ranked BM25 full-text search across all published posts and pages.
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
                    postTypeSlug: string;
                    slug: string;
                    title: string;
                    snippet: string;
                  }>;
                };
              };
              setSearchResults(json.data?.items ?? []);
            } finally {
              setSearching(false);
            }
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search published content..."
            className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-sky-600 hover:bg-sky-500 disabled:opacity-50"
          >
            {searching ? 'Searching...' : 'Search'}
          </button>
        </form>

        {searchResults.length > 0 && (
          <div className="space-y-2">
            {searchResults.map((hit) => (
              <div
                key={hit.id}
                className="p-3 rounded-lg bg-slate-950/70 border border-slate-800 text-xs"
              >
                <p className="font-semibold text-slate-100">
                  {hit.title}{' '}
                  <span className="font-mono text-slate-500">
                    ({hit.postTypeSlug}/{hit.slug})
                  </span>
                </p>
                {hit.snippet && <p className="text-slate-400 mt-1">{hit.snippet}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
