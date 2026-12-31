import { useCallback, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { auditAction, deviceName } from '../readable';
import { plainErrorMessage } from '../ui';
import { adminDateTime } from '../admin-dates';

interface SecurityEvent {
  at: string;
  action: string;
  byAdmin: boolean;
}

interface HistoryItem {
  at: string;
  ok: boolean;
  ip: string | null;
  device: string | null;
}

/** The person's own recent sign-ins and failed attempts. */
export function LoginHistoryCard() {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(20);
  const [failedOnly, setFailedOnly] = useState(false);

  const load = useCallback(async (nextLimit: number, onlyFailed: boolean) => {
      try {
        const res = await fetch(`/api/v1/auth/login-history?limit=${nextLimit}${onlyFailed ? '&failed=1' : ''}`);
        const json = (await res.json()) as { data?: HistoryItem[]; error?: { message: string } };
        if (!res.ok) throw new Error(json.error?.message ?? 'Could not load the sign-in history.');
        const rows = json.data ?? [];
        setItems(onlyFailed ? rows.filter((i) => !i.ok) : rows);
        // Security events are a bonus list: a failure here never hides the sign-ins.
        const ev = await fetch('/api/v1/auth/security-events?limit=10').catch(() => null);
        if (ev?.ok) setEvents(((await ev.json()) as { data?: { items?: SecurityEvent[] } }).data?.items ?? []);
      } catch (err) {
        setError(plainErrorMessage(err, 'Could not load the sign-in history.'));
      }
  }, []);

  useEffect(() => {
    void load(limit, failedOnly);
  }, [load, limit, failedOnly]);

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
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={failedOnly}
          onClick={() => setFailedOnly((v) => !v)}
          className="px-2.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-800"
        >
          {failedOnly ? 'Show all' : 'Failed attempts only'}
        </button>
        {limit < 100 && items !== null && items.length >= limit && (
          <button
            type="button"
            onClick={() => setLimit(100)}
            className="px-2.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-800"
          >
            Show more
          </button>
        )}
      </div>
      {items && items.length > 0 && (
        <ul className="divide-y divide-slate-800">
          {items.map((i, n) => (
            <li key={`${i.at}-${n}`} className="py-2">
              <p className="text-sm text-slate-100">
                {i.ok ? 'Signed in' : <span className="text-amber-300">Failed attempt</span>}
                {i.device ? ` · ${deviceName(i.device)}` : ''}
              </p>
              <p className="text-xs text-slate-400">
                {i.ip ?? 'Unknown IP'} · {adminDateTime(i.at)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {events.length > 0 && (
        <>
          <h3 className="text-sm font-bold text-slate-100 pt-2">Security events</h3>
          <ul className="divide-y divide-slate-800">
            {events.map((e, n) => (
              <li key={`${e.at}-${e.action}-${n}`} className="py-2">
                <p className="text-sm text-slate-100">{auditAction(e.action)}{e.byAdmin ? ' · by an administrator' : ''}</p>
                <p className="text-xs text-slate-400">{adminDateTime(e.at)}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
