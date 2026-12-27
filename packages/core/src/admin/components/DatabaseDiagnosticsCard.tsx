/** Tools → Database: engine, version, answer time, pool settings and a few row counts (no URL, no content). */
import { useEffect, useState } from 'react';
import { Database } from 'lucide-react';

export interface DbDiagnosticsView {
  dialect: 'sqlite' | 'postgres' | 'mysql';
  version: string | null;
  latencyMs: number | null;
  ok: boolean;
  pool: { max: number; connectTimeoutMs: number; statementTimeoutMs: number; ssl: string } | null;
  slowQueryMs: number;
  tables: Array<{ name: string; rows: number | null }>;
}

export function describeLatency(latencyMs: number | null, slowMs: number): string {
  if (latencyMs === null) return 'No answer';
  return slowMs > 0 && latencyMs >= slowMs ? `${latencyMs} ms (slow)` : `${latencyMs} ms`;
}

export function DatabaseDiagnosticsView({ data }: { data: DbDiagnosticsView }) {
  return (
    <div className="space-y-3 text-sm">
      {!data.ok && <p className="text-red-400">The database does not answer.</p>}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
        <dt className="text-slate-400">Engine</dt>
        <dd className="text-slate-100">{data.dialect}{data.version ? ` ${data.version}` : ''}</dd>
        <dt className="text-slate-400">Answer time</dt>
        <dd className="text-slate-100">{describeLatency(data.latencyMs, data.slowQueryMs)}</dd>
        {data.pool && (
          <>
            <dt className="text-slate-400">Connections (max)</dt>
            <dd className="text-slate-100">{data.pool.max}</dd>
            <dt className="text-slate-400">Secure connection</dt>
            <dd className="text-slate-100">{data.pool.ssl}</dd>
          </>
        )}
      </dl>
      <ul className="space-y-1">
        {data.tables.map((t) => (
          <li key={t.name} className="flex justify-between text-slate-100">
            <span className="font-mono text-slate-400">{t.name}</span>
            <span>{t.rows === null ? 'unknown' : t.rows}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DatabaseDiagnosticsCard() {
  const [data, setData] = useState<DbDiagnosticsView | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch('/api/v1/tools/database')
      .then(async (res) => {
        if (!res.ok) return null;
        const json = (await res.json()) as { success: boolean; data?: DbDiagnosticsView };
        return json.success && json.data ? json.data : null;
      })
      .catch(() => null)
      .then((d) => {
        setData(d);
        setLoaded(true);
      });
  }, []);

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
        <Database className="w-4 h-4 text-blue-400" /> Database
      </h2>
      {!loaded ? <p className="text-sm text-slate-400">Checking…</p> : !data ? <p className="text-sm text-slate-400">The database report could not be read.</p> : <DatabaseDiagnosticsView data={data} />}
    </div>
  );
}
