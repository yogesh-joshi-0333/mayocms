/** Plugins → Diagnostics: newest log lines, host-call statistics and the failure record of one plugin. */
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

export interface PluginDiagnosticsData {
  slug: string;
  isActive: boolean;
  failureCount: number;
  lastFailureAt: string | null;
  crashes: Array<{ at?: string; message?: string }>;
  logs: Array<{ at: string; level: 'info' | 'warn' | 'error'; message: string }>;
  hostCalls: { total: number; lastMinute: number; refused: number; byMethod: Record<string, number> };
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

  useEffect(() => {
    fetch(`/api/v1/plugins/${encodeURIComponent(slug)}/diagnostics`)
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
  }, [slug]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div role="dialog" aria-label={`Diagnostics for ${name}`} className="glass rounded-3xl p-6 w-full max-w-xl max-h-[85dvh] overflow-y-auto space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-100">Diagnostics: {name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>
        {!loaded ? <p className="text-sm text-slate-400">Loading…</p> : !data ? <p className="text-sm text-slate-400">The report could not be read.</p> : <PluginDiagnosticsView data={data} />}
      </div>
    </div>
  );
}
