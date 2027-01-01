import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { confirmDialog } from '../components/Dialog';
import { ArrowRightLeft, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { formatSiteDate } from '../../shared/site-date';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { ListSearch, NoMatches, SortButton, matchesSearch, nextSort, type SortDirection } from '../components/AdminList';

type RedirectStatusCode = 301 | 302 | 307 | 308 | 410;

interface RedirectItem {
  id: string;
  fromPath: string;
  toUrl: string;
  statusCode: RedirectStatusCode;
  isRegex: boolean;
  hits: number;
  createdAt: string;
}

interface NotFoundItem {
  path: string;
  hits: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

const STATUS_OPTIONS: Array<{ value: RedirectStatusCode; label: string }> = [
  { value: 301, label: '301 — Permanent' },
  { value: 302, label: '302 — Temporary' },
  { value: 307, label: '307 — Temporary, keep method' },
  { value: 308, label: '308 — Permanent, keep method' },
  { value: 410, label: '410 — Gone (no target)' },
];

interface RedirectsViewProps {
  settings: SiteBrandingSettings;
}

export function RedirectsView({ settings }: RedirectsViewProps) {
  const [items, setItems] = useState<RedirectItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [code, setCode] = useState('');
  const [sort, setSort] = useState<{ field: 'newest' | 'from' | 'to'; direction: SortDirection }>({ field: 'newest', direction: 'desc' });
  const shown = items.filter((r) => (!code || String(r.statusCode) === code) && matchesSearch(search, r.fromPath, r.toUrl));
  if (sort.field !== 'newest') {
    const text = (r: RedirectItem) => (sort.field === 'from' ? r.fromPath : r.toUrl ?? '');
    shown.sort((a, b) => text(a).localeCompare(text(b)) * (sort.direction === 'asc' ? 1 : -1));
  }

  const [fromPath, setFromPath] = useState('');
  const [toUrl, setToUrl] = useState('');
  const [statusCode, setStatusCode] = useState<RedirectStatusCode>(301);
  const [isRegex, setIsRegex] = useState(false);
  const [missing, setMissing] = useState<NotFoundItem[]>([]);
  const [saving, setSaving] = useState(false);

  const [editing, setEditing] = useState<RedirectItem | null>(null);
  const [editFrom, setEditFrom] = useState('');
  const [editTo, setEditTo] = useState('');
  const [editCode, setEditCode] = useState<RedirectStatusCode>(301);
  const [editIsRegex, setEditIsRegex] = useState(false);

  const loadRedirects = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/v1/redirects?limit=500');
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: RedirectItem[] };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load redirects.');
      }
      setItems(json.data.items);
      const missingRes = await fetch('/api/v1/redirects/not-found');
      const missingJson = (await missingRes.json()) as { success: boolean; data?: { items: NotFoundItem[] } };
      if (missingRes.ok && missingJson.success && missingJson.data) setMissing(missingJson.data.items);
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Unable to load redirects.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRedirects();
  }, [loadRedirects]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setAdded(null);
    setError(null);
    try {
      const res = await fetch('/api/v1/redirects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromPath, toUrl: statusCode === 410 ? '' : toUrl, statusCode, isRegex }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to create redirect.');
      }
      setAdded(statusCode === 410 ? `${fromPath} now answers “gone”.` : `Added: ${fromPath} now goes to ${toUrl}.`);
      setFromPath('');
      setToUrl('');
      setStatusCode(301);
      setIsRegex(false);
      await loadRedirects();
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to create redirect.'));
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/redirects/${editing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromPath: editFrom, toUrl: editCode === 410 ? '' : editTo, statusCode: editCode, isRegex: editIsRegex }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to update redirect.');
      }
      setEditing(null);
      await loadRedirects();
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to update redirect.'));
    } finally {
      setSaving(false);
    }
  };

  const dismissMissing = async (path?: string) => {
    const url = path ? `/api/v1/redirects/not-found?path=${encodeURIComponent(path)}` : '/api/v1/redirects/not-found';
    const res = await fetch(url, { method: 'DELETE' });
    if (res.ok) await loadRedirects();
    else setError(await failureMessage(res, 'Failed to clear the missing-page log.'));
  };

  const handleDelete = async (item: RedirectItem) => {
    if (!(await confirmDialog({ title: 'Delete this redirect?', message: `Visitors to ${item.fromPath} will no longer be redirected.`, confirmText: 'Delete', danger: true }))) return;
    setError(null);
    const res = await fetch(`/api/v1/redirects/${item.id}`, { method: 'DELETE' });
    if (res.ok) {
      await loadRedirects();
    } else setError(await failureMessage(res, 'Failed to delete the redirect.'));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <ArrowRightLeft className="w-6 h-6 text-blue-400" /> URL Redirects
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Manage permanent (301, 308) and temporary (302, 307) redirects, or answer 410 Gone for a page removed for good. Trailing slashes are matched automatically. A regular-expression rule matches a whole family of addresses, like <span className="font-mono">^/old/(.*)$</span> to <span className="font-mono">/new/$1</span>; an exact rule always wins over a pattern.
        </p>
      </div>

      {added && !error && (
        <p role="status" className="p-3 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">{added}</p>
      )}
      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <form onSubmit={(e) => void handleCreate(e)} className="rounded-3xl glass p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Add Redirect</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="redirect-from" className="block text-sm font-medium text-slate-200 mb-1">
              From Path
            </label>
            <input
              id="redirect-from"
              type="text"
              required
              value={fromPath}
              onChange={(e) => setFromPath(e.target.value)}
              placeholder="/old-page"
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="redirect-to" className="block text-sm font-medium text-slate-200 mb-1">
              To URL
            </label>
            <input
              id="redirect-to"
              type="text"
              required={statusCode !== 410}
              disabled={statusCode === 410}
              value={statusCode === 410 ? '' : toUrl}
              onChange={(e) => setToUrl(e.target.value)}
              placeholder="/new-page or https://..."
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
            />
          </div>
          <div>
            <label htmlFor="redirect-status" className="block text-sm font-medium text-slate-200 mb-1">
              Status Code
            </label>
            <select
              id="redirect-status"
              value={statusCode}
              onChange={(e) => setStatusCode(Number(e.target.value) as RedirectStatusCode)}
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
            >
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        </div>
        <label htmlFor="redirect-regex" className="flex items-start gap-2 text-sm text-slate-200">
          <input
            id="redirect-regex"
            type="checkbox"
            checked={isRegex}
            onChange={(e) => setIsRegex(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            Regular expression
            <span className="block text-xs text-slate-400">From is an anchored pattern like <span className="font-mono">^/old/(.*)$</span>; reuse captures in the target as <span className="font-mono">$1</span>.</span>
          </span>
        </label>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Add Redirect
          </button>
        </div>
      </form>

      {missing.length > 0 && (
        <div className="rounded-3xl glass p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-bold text-slate-100">Missing pages (404)</h2>
            <BusyButton type="button" onClick={() => dismissMissing()} className="text-xs text-slate-400 hover:text-slate-100">
              Clear log
            </BusyButton>
          </div>
          <p className="text-sm text-slate-400">
            Addresses visitors asked for that do not exist, most asked first. Create a redirect for the ones that should land somewhere.
          </p>
          <div className="divide-y divide-slate-800">
            {missing.map((item) => (
              <div key={item.path} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-0.5">
                  <span className="font-mono text-sm text-slate-100 break-all">{item.path}</span>
                  <p className="text-xs text-slate-400">
                    {item.hits} {item.hits === 1 ? 'visit' : 'visits'} · last {formatSiteDate(item.lastSeenAt, settings)}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setFromPath(item.path);
                      document.getElementById('redirect-to')?.focus();
                    }}
                    aria-label={`Create redirect for ${item.path}`}
                    className="px-3 py-1.5 rounded text-xs font-semibold text-white"
                    style={brandStyle(settings.adminColor)}
                  >
                    Create redirect
                  </button>
                  <BusyButton
                    type="button"
                    onClick={() => dismissMissing(item.path)}
                    aria-label={`Dismiss ${item.path}`}
                    className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  >
                    <X className="w-4 h-4" />
                  </BusyButton>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-3xl glass p-6 space-y-4">
        <h2 className="text-base font-bold text-slate-100">Configured Redirects</h2>
        {loading ? (
          <p className="text-sm text-slate-400">Loading redirects...</p>
        ) : loadError && items.length === 0 ? (
          <LoadErrorState what="redirects" detail={loadError} onRetry={() => void loadRedirects()} />
        ) : items.length === 0 ? (
          <EmptyState title="No redirects yet." purpose="Send an old address to a new one so visitors and search engines do not land on an error page." />
        ) : (
          <>
          <div className="flex flex-wrap items-center gap-2">
            <ListSearch value={search} onChange={setSearch} label="Search redirects" />
            <select aria-label="Filter by status code" value={code} onChange={(e) => setCode(e.target.value)} className="px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm">
              <option value="">All codes</option>
              {[...new Set(items.map((r) => r.statusCode))].sort().map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          {items.length >= 500 && <p className="text-xs text-slate-400">The newest 500 redirects are listed and searched here.</p>}
          {shown.length === 0 && <NoMatches onClear={() => { setSearch(''); setCode(''); }} />}
          {shown.length > 0 && (
            <div className="flex gap-4 text-xs text-slate-400">
              {([['from', 'From'], ['to', 'To']] as const).map(([field, label]) => (
                <SortButton key={field} field={field} label={label} sort={sort} onSort={(next) => setSort(nextSort(sort, next, { field: 'newest', direction: 'desc' }))} />
              ))}
            </div>
          )}
          <div className="divide-y divide-slate-800">
            {shown.map((item) => (
              <div key={item.id} className="py-3 flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm text-slate-100">{item.fromPath}</span>
                    {item.isRegex && <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-300 border border-amber-500/40 rounded px-1.5 py-0.5">regex</span>}
                    <span className="text-slate-500">→</span>
                    <span className="font-mono text-sm text-blue-400 break-all">{item.toUrl || '— gone'}</span>
                  </div>
                  <p className="text-xs text-slate-400">
                    HTTP {item.statusCode} · {item.hits} {item.hits === 1 ? 'hit' : 'hits'}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(item);
                      setEditFrom(item.fromPath);
                      setEditTo(item.toUrl);
                      setEditCode(item.statusCode);
                      setEditIsRegex(item.isRegex);
                    }}
                    aria-label={`Edit redirect ${item.fromPath}`}
                    className="p-1.5 rounded text-slate-300 hover:text-slate-100 hover:bg-slate-800"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                  <BusyButton
                    type="button"
                    onClick={() => handleDelete(item)}
                    aria-label={`Delete redirect ${item.fromPath}`}
                    className="p-1.5 rounded text-red-400 hover:bg-red-500/10"
                  >
                    <Trash2 className="w-4 h-4" />
                  </BusyButton>
                </div>
              </div>
            ))}
          </div>
          </>
        )}
      </div>

      {editing && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <h3 className="text-lg font-bold text-slate-100">Edit Redirect</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close edit redirect"
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={(e) => void handleUpdate(e)} className="space-y-4">
              <div>
                <label htmlFor="edit-redirect-from" className="block text-sm font-medium text-slate-200 mb-1">
                  From Path
                </label>
                <input
                  id="edit-redirect-from"
                  type="text"
                  required
                  value={editFrom}
                  onChange={(e) => setEditFrom(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="edit-redirect-to" className="block text-sm font-medium text-slate-200 mb-1">
                  To URL
                </label>
                <input
                  id="edit-redirect-to"
                  type="text"
                  required={editCode !== 410}
                  disabled={editCode === 410}
                  value={editCode === 410 ? '' : editTo}
                  onChange={(e) => setEditTo(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="edit-redirect-code" className="block text-sm font-medium text-slate-200 mb-1">
                  Status Code
                </label>
                <select
                  id="edit-redirect-code"
                  value={editCode}
                  onChange={(e) => setEditCode(Number(e.target.value) as RedirectStatusCode)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                >
                  {STATUS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>
              <label htmlFor="edit-redirect-regex" className="flex items-start gap-2 text-sm text-slate-200">
                <input
                  id="edit-redirect-regex"
                  type="checkbox"
                  checked={editIsRegex}
                  onChange={(e) => setEditIsRegex(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Regular expression
                  <span className="block text-xs text-slate-400">From is an anchored pattern like <span className="font-mono">^/old/(.*)$</span>; reuse captures in the target as <span className="font-mono">$1</span>.</span>
                </span>
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.adminColor)}
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
