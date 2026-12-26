import { useCallback, useEffect, useState } from 'react';
import { Download, Loader2, ScrollText, ShieldCheck } from 'lucide-react';
import { brandStyle } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { EmptyState } from '../components/EmptyState';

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

const PAGE = 50;

/** Read-only view of the tamper-evident audit log, with chain verification and export. */
export function AuditLogView({ settings }: { settings: SiteBrandingSettings }) {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<Verification | null>(null);

  const load = useCallback(async (afterSeq?: number) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE) });
      if (afterSeq !== undefined) qs.set('afterSeq', String(afterSeq));
      const res = await fetch(`/api/v1/audit?${qs}`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: AuditItem[]; nextAfterSeq: number | null };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to load the audit log.');
      setItems((prev) => (afterSeq === undefined ? json.data!.items : [...prev, ...json.data!.items]));
      setMore(json.data.nextAfterSeq !== null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load the audit log.');
    } finally {
      setLoading(false);
    }
  }, []);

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
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <ScrollText className="w-6 h-6 text-blue-400" /> Audit log
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Append-only record of sensitive admin actions. Each entry is chained to the one before it, so edits are detectable.
        </p>
      </div>

      {error && <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void verify()}
          disabled={verifying}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          style={brandStyle(settings.adminColor)}
        >
          {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
          Verify chain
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
              ? `Chain intact (${result.count} entries checked).`
              : `Chain broken at entry ${result.brokenAtSeq}: ${result.reason}`}
          </span>
        )}
      </div>

      <div className="rounded-3xl glass p-6 space-y-4">
        {items.length === 0 && !loading ? (
          <EmptyState title="No audit entries yet." purpose="Sign-ins, changes to users and settings are recorded here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <caption className="sr-only">Audit log entries, oldest first</caption>
              <thead className="text-slate-300">
                <tr>
                  <th scope="col" className="py-2 pr-4">#</th>
                  <th scope="col" className="py-2 pr-4">Time</th>
                  <th scope="col" className="py-2 pr-4">Actor</th>
                  <th scope="col" className="py-2 pr-4">Action</th>
                  <th scope="col" className="py-2 pr-4">Target</th>
                  <th scope="col" className="py-2">Details</th>
                </tr>
              </thead>
              <tbody className="text-slate-200">
                {items.map((e) => (
                  <tr key={e.seq} className="border-t border-slate-700/50 align-top">
                    <td className="py-2 pr-4 font-mono">{e.seq}</td>
                    <td className="py-2 pr-4 whitespace-nowrap">{e.at}</td>
                    <td className="py-2 pr-4 font-mono">{e.actorId ?? 'system'}</td>
                    <td className="py-2 pr-4 font-mono">{e.action}</td>
                    <td className="py-2 pr-4 font-mono">{[e.targetType, e.targetId].filter(Boolean).join(':') || '-'}</td>
                    <td className="py-2 font-mono text-xs break-all">{e.details == null ? '' : JSON.stringify(e.details)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {loading && <p className="text-sm text-slate-400">Loading...</p>}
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
