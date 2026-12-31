import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, ScrollText, ShieldCheck } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { auditAction, auditDetails } from '../readable';
import { adminDateTime } from '../admin-dates';
import { PageSizeSelect, type AdminPageSize } from '../components/AdminList';

interface AuditItem {
  seq: number;
  at: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: unknown;
}

type Verification = { ok: true; count: number } | { ok: false; count: number; brokenAtSeq: number; reason: string };


/** Read-only view of the tamper-evident audit log, with chain verification and export. */
export function AuditLogView({ settings }: { settings: SiteBrandingSettings }) {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<Verification | null>(null);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // Filters apply on submit, so typing does not reload the list on every key.
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  const [applied, setApplied] = useState({ action: '', from: '', to: '' });

  const load = useCallback(async (beforeSeq?: number) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ order: 'newest', limit: String(perPage) });
      if (beforeSeq !== undefined) qs.set('beforeSeq', String(beforeSeq));
      if (applied.action.trim()) qs.set('action', applied.action.trim());
      if (applied.from) qs.set('from', new Date(`${applied.from}T00:00:00`).toISOString());
      if (applied.to) qs.set('to', new Date(`${applied.to}T23:59:59.999`).toISOString());
      const res = await fetch(`/api/v1/audit?${qs}`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: AuditItem[]; names: Record<string, string>; nextBeforeSeq: number | null };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to load the audit log.');
      setItems((prev) => (beforeSeq === undefined ? json.data!.items : [...prev, ...json.data!.items]));
      setNames((prev) => ({ ...prev, ...json.data!.names }));
      setMore(json.data.nextBeforeSeq !== null);
      setLoadFailed(false);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load the audit log.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [applied, perPage]);

  useEffect(() => {
    void load();
  }, [load]);

  async function verify() {
    setVerifying(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/audit/verify');
      const json = (await res.json()) as { success: boolean; data?: Verification; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Verification failed.');
      setResult(json.data);
    } catch (err) {
      setError(plainErrorMessage(err, 'Verification failed.'));
    } finally {
      setVerifying(false);
    }
  }

  const who = (e: AuditItem) =>
    e.actorId ? (names[e.actorId] ?? 'A deleted user') : e.action === 'auth.login_failed' ? 'Someone not signed in' : 'Mayo';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <ScrollText className="w-6 h-6 text-blue-400" /> Audit log
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Who did what on this site, newest first. Entries cannot be edited here, and the check below shows if someone changed them in the database.
        </p>
      </div>

      {error && !(loadFailed && items.length === 0) && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void verify()}
          disabled={verifying}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          style={brandStyle(settings.adminColor)}
        >
          {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
          Check for changes
        </button>
        <a
          href="/api/v1/audit/export?format=csv"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-slate-100 border border-slate-600"
        >
          <Download className="w-4 h-4" /> Export CSV
        </a>
        <a
          href="/api/v1/audit/export?format=ndjson"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-slate-100 border border-slate-600"
        >
          <Download className="w-4 h-4" /> Export NDJSON
        </a>
        {result && (
          <span role="status" className={`text-sm ${result.ok ? 'text-emerald-300' : 'text-red-300'}`}>
            {result.ok
              ? `No entry was changed (${result.count} checked).`
              : `Entry ${result.brokenAtSeq} was changed or removed: ${result.reason}`}
          </span>
        )}
      </div>

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ action, from, to });
        }}
      >
        <label className="text-sm text-slate-300 flex flex-col gap-1">
          What happened
          <input
            type="text"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            placeholder="for example sign-in, user, backup"
            className="px-3 py-2 rounded bg-slate-900 border border-slate-600 text-slate-100"
          />
        </label>
        <label className="text-sm text-slate-300 flex flex-col gap-1">
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-3 py-2 rounded bg-slate-900 border border-slate-600 text-slate-100" />
        </label>
        <label className="text-sm text-slate-300 flex flex-col gap-1">
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-3 py-2 rounded bg-slate-900 border border-slate-600 text-slate-100" />
        </label>
        <PageSizeSelect value={perPage} onChange={setPerPage} label="Entries per page" />
        <button type="submit" disabled={loading} className="px-4 py-2 rounded text-sm font-semibold text-slate-100 border border-slate-600 disabled:opacity-50">
          Filter
        </button>
        {(applied.action || applied.from || applied.to) && (
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setAction('');
              setFrom('');
              setTo('');
              setApplied({ action: '', from: '', to: '' });
            }}
            className="px-4 py-2 rounded text-sm font-semibold text-slate-100 border border-slate-600 disabled:opacity-50"
          >
            Clear filters
          </button>
        )}
      </form>

      <div className="rounded-3xl glass p-6 space-y-4">
        {loadFailed && items.length === 0 && !loading ? (
          <LoadErrorState what="audit log" detail={error} onRetry={() => void load()} />
        ) : items.length === 0 && !loading ? (
          <EmptyState
            title={applied.action || applied.from || applied.to ? 'No entries match these filters.' : 'No audit entries yet.'}
            purpose="Sign-ins, changes to users and settings are recorded here."
          />
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Audit log entries">
            <table className="w-full text-sm text-left">
              <caption className="sr-only">Audit log entries, newest first</caption>
              <thead className="text-slate-300">
                <tr>
                  <th scope="col" className="py-2 pr-4">#</th>
                  <th scope="col" className="py-2 pr-4">Time</th>
                  <th scope="col" className="py-2 pr-4">Who</th>
                  <th scope="col" className="py-2 pr-4">What</th>
                  <th scope="col" className="py-2 pr-4">On</th>
                  <th scope="col" className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="text-slate-200">
                {items.map((e) => (
                  <tr key={e.seq} className="border-t border-slate-700/50 align-top">
                    <td className="py-2 pr-4 font-mono">{e.seq}</td>
                    <td className="py-2 pr-4 whitespace-nowrap" title={e.at}>{adminDateTime(e.at)}</td>
                    <td className="py-2 pr-4" title={e.actorId ?? undefined}>{who(e)}</td>
                    <td className="py-2 pr-4" title={e.action}>{auditAction(e.action)}</td>
                    <td className="py-2 pr-4 break-all">
                    {(e.targetId && names[e.targetId]) || e.targetId || '-'}
                    {e.targetType ? <span className="block text-xs text-slate-400">{e.targetType.replace(/[-_]+/g, ' ')}</span> : null}
                  </td>
                    <td className="py-2 text-xs break-words">{auditDetails(e.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {loading && <p role="status" className="text-sm text-slate-400">Loading…</p>}
        {more && !loading && (
          <button
            type="button"
            onClick={() => void load(items[items.length - 1]?.seq)}
            className="px-4 py-2 rounded text-sm font-semibold text-slate-100 border border-slate-600"
          >
            Load more
          </button>
        )}
      </div>
    </div>
  );
}
