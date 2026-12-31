/** Plugins → Diagnostics: newest log lines, host-call statistics and the failure record of one plugin. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { BusyButton } from './BusyButton';
import { ModalKeys } from './ModalKeys';

export interface PluginDiagnosticsData {
  slug: string;
  isActive: boolean;
  failureCount: number;
  lastFailureAt: string | null;
  crashes: Array<{ at?: string; message?: string }>;
  logs: Array<{ at: string; level: 'info' | 'warn' | 'error'; message: string }>;
  logCounts?: { info: number; warn: number; error: number };
  hostCalls: { total: number; lastMinute: number; refused: number; byMethod: Record<string, number> };
  permissions?: { declared: string[]; approved: string[] };
  jobs?: { pending: number; nextRunAt: string | null; maxAttempts: number };
  deadJobs?: Array<{ id: string; name: string; attempts: number; failedAt: string; error: string }>;
}

export function PluginDiagnosticsView({ data }: { data: PluginDiagnosticsData }) {
  const methods = Object.entries(data.hostCalls.byMethod).sort((a, b) => b[1] - a[1]);
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
        <dt className="text-slate-400">Failures</dt>
        <dd className="text-slate-100">{data.failureCount}</dd>
        <dt className="text-slate-400">Last failure</dt>
        <dd className="text-slate-100">{data.lastFailureAt ?? 'None'}</dd>
        <dt className="text-slate-400">Host calls (total)</dt>
        <dd className="text-slate-100">{data.hostCalls.total}</dd>
        <dt className="text-slate-400">Host calls (last minute)</dt>
        <dd className="text-slate-100">{data.hostCalls.lastMinute}</dd>
        <dt className="text-slate-400">Stopped by the limit</dt>
        <dd className="text-slate-100">{data.hostCalls.refused}</dd>
        {data.jobs && (
          <>
            <dt className="text-slate-400">Pending jobs</dt>
            <dd className="text-slate-100">{data.jobs.pending}{data.jobs.nextRunAt ? ` (next ${data.jobs.nextRunAt})` : ''}</dd>
          </>
        )}
        {data.permissions && (
          <>
            <dt className="text-slate-400">Permissions approved</dt>
            <dd className="text-slate-100">{data.permissions.approved.length} of {data.permissions.declared.length} declared</dd>
          </>
        )}
      </dl>
      {methods.length > 0 && (
        <ul className="space-y-1">
          {methods.map(([name, count]) => (
            <li key={name} className="flex justify-between text-slate-100">
              <span className="font-mono text-slate-400">{name}</span>
              <span>{count}</span>
            </li>
          ))}
        </ul>
      )}
      {(data.deadJobs?.length ?? 0) > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-slate-300 mb-1">Jobs that failed every try</h3>
          <ul className="space-y-1 text-xs">
            {data.deadJobs!.map((j) => (
              <li key={j.id} className="text-red-300">
                {j.failedAt} {j.name} ({j.attempts} tries): {j.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3 className="text-xs font-semibold text-slate-300 mb-1">Newest log lines</h3>
        {data.logs.length === 0 ? (
          <p className="text-slate-400">No log lines yet.</p>
        ) : (
          <ul className="space-y-1 font-mono text-xs">
            {[...data.logs].reverse().map((l, i) => (
              <li key={`${l.at}-${i}`} className={l.level === 'error' ? 'text-red-400' : l.level === 'warn' ? 'text-amber-400' : 'text-slate-300'}>
                {l.at} [{l.level}] {l.message}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function PluginDiagnosticsDialog({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const [data, setData] = useState<PluginDiagnosticsData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  const reset = async () => {
    setResetting(true);
    setResetError('');
    try {
      const res = await fetch(`/api/v1/plugins/${encodeURIComponent(slug)}/diagnostics/reset`, { method: 'POST' });
      const json = (await res.json().catch(() => null)) as { success: boolean; data?: Partial<PluginDiagnosticsData> } | null;
      if (!res.ok || !json?.success) throw new Error('reset failed');
      setData((prev) => (prev ? { ...prev, failureCount: 0, lastFailureAt: null, crashes: [], logs: [], hostCalls: { total: 0, lastMinute: 0, refused: 0, byMethod: {} } } : prev));
    } catch {
      setResetError('The failure record could not be cleared. Try again.');
    } finally {
      setResetting(false);
    }
  };
  const [level, setLevel] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch(`/api/v1/plugins/${encodeURIComponent(slug)}/diagnostics${level ? `?level=${level}` : ''}`)
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { success: boolean; data?: PluginDiagnosticsData };
        return json.success && json.data ? json.data : null;
      })
      .catch(() => null)
      .then((d) => {
        setData(d);
        setLoaded(true);
      });
  }, [slug, level, reload]);

  return (
    <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div role="dialog" aria-modal="true" aria-label={`Diagnostics for ${name}`} className="glass rounded-3xl p-6 w-full max-w-xl max-h-[85dvh] overflow-y-auto space-y-4">
            <ModalKeys onClose={onClose} />
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-100">Diagnostics: {name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-400" htmlFor="diagnostics-level">Log level</label>
          <select id="diagnostics-level" value={level} onChange={(e) => setLevel(e.target.value)} className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs">
            <option value="">All</option>
            <option value="info">Info</option>
            <option value="warn">Warnings</option>
            <option value="error">Errors</option>
          </select>
          <BusyButton
            type="button"
            className="ml-auto px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
            onClick={() => fetch(`/api/v1/plugins/${encodeURIComponent(slug)}/diagnostics`, { method: 'DELETE' }).then(() => setReload((n) => n + 1))}
          >
            Clear logs
          </BusyButton>
        </div>
        {!loaded ? <p className="text-sm text-slate-400">Loading…</p> : !data ? <p className="text-sm text-slate-400">The report could not be read.</p> : <PluginDiagnosticsView data={data} />}
        {data && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void reset()}
              disabled={resetting || (data.failureCount === 0 && data.logs.length === 0)}
              className="rounded-xl border border-slate-600 px-3 py-1.5 text-sm text-slate-200 disabled:opacity-50"
            >
              {resetting ? 'Clearing…' : 'Clear failure record'}
            </button>
            {resetError && <p role="alert" className="text-sm text-red-400">{resetError}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
