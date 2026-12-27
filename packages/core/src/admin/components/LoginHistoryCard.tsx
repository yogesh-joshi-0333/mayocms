import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { deviceName } from '../readable';

interface HistoryItem {
  at: string;
  ok: boolean;
  ip: string | null;
  device: string | null;
}

/** The person's own recent sign-ins and failed attempts. */
export function LoginHistoryCard() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/v1/auth/login-history');
        const json = (await res.json()) as { data?: HistoryItem[]; error?: { message: string } };
        if (!res.ok) throw new Error(json.error?.message ?? 'Could not load the sign-in history.');
        setItems(json.data ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the sign-in history.');
      }
    })();
  }, []);

  return (
    <section className="rounded-3xl glass p-5 space-y-3" aria-labelledby="login-history-title">
      <h2 id="login-history-title" className="text-base font-bold text-slate-100 flex items-center gap-2">
        <History className="w-4 h-4 text-blue-400" aria-hidden="true" /> Recent sign-ins
      </h2>
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
      {items === null && !error && <p className="text-xs text-slate-400">Loading…</p>}
      {items && items.length === 0 && <p className="text-xs text-slate-400">Nothing recorded yet.</p>}
      {items && items.length > 0 && (
        <ul className="divide-y divide-slate-800">
          {items.map((i, n) => (
            <li key={`${i.at}-${n}`} className="py-2">
              <p className="text-sm text-slate-100">
                {i.ok ? 'Signed in' : <span className="text-amber-300">Failed attempt</span>}
                {i.device ? ` · ${deviceName(i.device)}` : ''}
              </p>
              <p className="text-xs text-slate-400">
                {i.ip ?? 'Unknown IP'} · {new Date(i.at).toLocaleString()}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
