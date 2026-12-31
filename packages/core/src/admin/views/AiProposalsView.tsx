import { useCallback, useEffect, useState } from 'react';
import { confirmDialog } from '../components/Dialog';
import { Check, Loader2, Sparkles, Undo2, X } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import type { SiteBrandingSettings } from '../types';
import { LoadErrorState } from '../components/EmptyState';
import { ModalKeys } from '../components/ModalKeys';
import { adminDateTime } from '../admin-dates';

interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

interface Proposal {
  id: string;
  tool: string;
  input: unknown;
  target: string;
  diff: { changes: FieldChange[] };
  status: string;
  authorName: string | null;
  via: string;
  reviewerName: string | null;
  note: string | null;
  backup: string | null;
  createdAt: string;
  expiresAt?: string;
  reviewedAt: string | null;
}

const STATUSES = ['pending', 'applied', 'rejected', 'stale', 'undone', 'expired', ''] as const;
const STATUS_LABEL: Record<string, string> = { pending: 'Pending', applied: 'Applied', rejected: 'Rejected', stale: 'Stale', undone: 'Undone', expired: 'Expired', applying: 'Applying', '': 'All' };
const STATUS_CLASS: Record<string, string> = {
  pending: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  applied: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  rejected: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  stale: 'bg-red-500/15 text-red-300 border-red-500/30',
  undone: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  expired: 'bg-slate-500/15 text-slate-400 border-slate-500/30',
};

const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const when = (iso: string | null) => (iso ? adminDateTime(iso) : '');

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = (await res.json()) as { success: boolean; data?: T; error?: { message: string } };
  if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Request failed.');
  return json.data as T;
}

export function AiProposalsView({ settings }: { settings: SiteBrandingSettings }) {
  const [status, setStatus] = useState<string>('pending');
  const [items, setItems] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState<Proposal | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await call<{ items: Proposal[] }>(`/api/v1/ai/proposals?limit=100${status ? `&status=${status}` : ''}`);
      setItems(data.items);
      setLoadFailed(false);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load proposals.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (p: Proposal, action: 'approve' | 'reject' | 'undo') => {
    if (action === 'undo' && !(await confirmDialog({ title: 'Undo this change?', message: 'The previous version is put back.', confirmText: 'Undo' }))) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await call<Proposal>(`/api/v1/ai/proposals/${p.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
      });
      setMessage(`Proposal ${action === 'approve' ? 'applied' : action === 'reject' ? 'rejected' : 'undone'}.`);
      setOpen(updated);
      setNote('');
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'Action failed.'));
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <Sparkles className="w-6 h-6 text-blue-400" aria-hidden="true" /> AI Proposals
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Changes an AI assistant asked for. Nothing changes until you approve; approving re-checks your permissions and refuses a proposal whose target changed since.
        </p>
      </div>

      {error && !(loadFailed && items.length === 0) && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
          {message}
        </div>
      )}

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {STATUSES.map((s) => (
          <button
            key={s || 'all'}
            type="button"
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
            className={`px-3 py-1.5 rounded-full text-sm border ${status === s ? 'border-slate-300 text-slate-100 bg-slate-800' : 'border-slate-700 text-slate-300 hover:bg-slate-800'}`}
          >
            {STATUS_LABEL[s]}
          </button>
        ))}
      </div>

      <div className="rounded-3xl glass p-6">
        {loading ? (
          <p className="text-sm text-slate-400">Loading proposals...</p>
        ) : loadFailed && items.length === 0 ? (
          <LoadErrorState what="proposals" detail={error} onRetry={() => void load()} />
        ) : items.length === 0 ? (
          <p className="text-sm text-slate-400">No proposals here.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">AI proposals</caption>
              <thead>
                <tr className="text-left text-slate-400 border-b border-slate-800">
                  <th scope="col" className="py-2 pr-3 font-medium">Tool</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Target</th>
                  <th scope="col" className="py-2 pr-3 font-medium">By</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Created</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Status</th>
                  <th scope="col" className="py-2 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {items.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3 font-mono text-slate-100">{p.tool}</td>
                    <td className="py-2.5 pr-3 font-mono text-slate-300 break-all">{p.target}</td>
                    <td className="py-2.5 pr-3 text-slate-300">{p.authorName ?? '—'} <span className="text-slate-500">via {p.via}</span></td>
                    <td className="py-2.5 pr-3 text-slate-400">{when(p.createdAt)}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`px-2 py-0.5 rounded-full border text-xs ${STATUS_CLASS[p.status] ?? STATUS_CLASS.rejected}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(p);
                          setNote('');
                          setMessage(null);
                        }}
                        aria-label={`Review ${p.tool} proposal for ${p.target}`}
                        className="px-3 py-1 rounded text-sm text-slate-200 border border-slate-700 hover:bg-slate-800"
                      >
                        Review
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/75 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="proposal-title">
          <div className="max-w-3xl w-full max-h-[90dvh] overflow-y-auto rounded-3xl glass-strong p-6 space-y-4">
            <ModalKeys onClose={() => setOpen(null)} error={error} />
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <h2 id="proposal-title" className="text-lg font-bold text-slate-100">
                <span className="font-mono">{open.tool}</span> → <span className="font-mono break-all">{open.target}</span>
              </h2>
              <button type="button" onClick={() => setOpen(null)} aria-label="Close proposal" className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-slate-400">
              {STATUS_LABEL[open.status] ?? open.status} · asked by {open.authorName ?? 'unknown'} via {open.via} on {when(open.createdAt)}
              {open.reviewerName ? ` · reviewed by ${open.reviewerName} on ${when(open.reviewedAt)}` : ''}
              {open.backup ? ` · backup ${open.backup}` : ''}
            </p>
            {open.note && <p className="text-sm text-slate-300">Note: {open.note}</p>}

            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Changes">
              <table className="w-full text-sm">
                <caption className="text-left text-slate-300 font-semibold pb-2">Changes (site content is shown as data)</caption>
                <thead>
                  <tr className="text-left text-slate-400 border-b border-slate-800">
                    <th scope="col" className="py-2 pr-3 font-medium">Field</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Before</th>
                    <th scope="col" className="py-2 font-medium">After</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 align-top">
                  {open.diff.changes.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-2 text-slate-400">No changes.</td>
                    </tr>
                  ) : (
                    open.diff.changes.map((c) => (
                      <tr key={c.field}>
                        <th scope="row" className="py-2 pr-3 font-mono text-slate-200 font-normal">{c.field}</th>
                        <td className="py-2 pr-3"><pre className="whitespace-pre-wrap break-words text-red-300 bg-red-500/5 rounded p-1.5 max-h-60 overflow-y-auto">{show(c.before)}</pre></td>
                        <td className="py-2"><pre className="whitespace-pre-wrap break-words text-emerald-300 bg-emerald-500/5 rounded p-1.5 max-h-60 overflow-y-auto">{show(c.after)}</pre></td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <details className="text-sm text-slate-300">
              <summary className="cursor-pointer">Tool input</summary>
              <pre className="whitespace-pre-wrap break-words mt-2 p-2 rounded bg-slate-950 border border-slate-800 max-h-60 overflow-y-auto">{show(open.input)}</pre>
            </details>

            {open.status === 'pending' && (
              <div className="space-y-3">
                <div>
                  <label htmlFor="proposal-note" className="block text-sm font-medium text-slate-200 mb-1">Note (optional)</label>
                  <textarea
                    id="proposal-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={2}
                    maxLength={2000}
                    className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act(open, 'reject')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm text-slate-200 border border-slate-700 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <X className="w-4 h-4" aria-hidden="true" /> Reject
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act(open, 'approve')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                    style={brandStyle(settings.adminColor)}
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />} Approve and apply
                  </button>
                </div>
              </div>
            )}
            {open.status === 'applied' && (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act(open, 'undo')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm text-slate-200 border border-slate-700 hover:bg-slate-800 disabled:opacity-50"
                >
                  <Undo2 className="w-4 h-4" aria-hidden="true" /> Undo
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
