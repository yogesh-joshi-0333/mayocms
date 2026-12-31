import { useCallback, useEffect, useState } from 'react';
import { Laptop } from 'lucide-react';
import { deviceName } from '../readable';
import { promptDialog } from './Dialog';
import { plainErrorMessage } from '../ui';
import { adminDateTime } from '../admin-dates';

interface SessionItem {
  id: string;
  current: boolean;
  device: string;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
}

/** Devices signed in to this account, with sign-out for the others. */
export function SessionsCard() {
  const [items, setItems] = useState<SessionItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/auth/sessions');
      const json = (await res.json()) as { data?: SessionItem[]; error?: { message: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not load sessions.');
      setItems(json.data ?? []);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not load sessions.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(path, { method: 'DELETE' });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { revokedCount?: number };
        error?: { message: string };
      };
      if (!res.ok) {
        throw new Error(json.error?.message ?? 'Could not sign out.');
      }
      if (typeof json.data?.revokedCount === 'number') {
        const n = json.data.revokedCount;
        setNotice(n === 0 ? 'No other sessions were signed in.' : `Signed out ${n} other session${n === 1 ? '' : 's'}.`);
      }
      await load();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not sign out.'));
    } finally {
      setBusy(false);
    }
  };

  const button =
    'px-3 py-1.5 rounded text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50';
  const others = (items ?? []).filter((s) => !s.current);

  return (
    <section className="rounded-3xl glass p-5 space-y-3" aria-labelledby="sessions-title">
      <h2 id="sessions-title" className="text-base font-bold text-slate-100 flex items-center gap-2">
        <Laptop className="w-4 h-4 text-blue-400" aria-hidden="true" /> Active sessions
      </h2>
      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="text-xs text-emerald-300">
          {notice}
        </p>
      )}
      {items === null && !error && <p className="text-xs text-slate-400">Loading…</p>}
      {items && (
        <ul className="divide-y divide-slate-800">
          {items.map((s) => (
            <li key={s.id} className="py-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-slate-100 truncate" title={s.device}>
                  {deviceName(s.device)} {s.current && <span className="text-emerald-300 text-xs">(this device)</span>}
                </p>
                <p className="text-xs text-slate-400">
                  {s.ip ?? 'Unknown IP'} · signed in {adminDateTime(s.createdAt)}
                  {s.lastSeenAt ? ` · last active ${adminDateTime(s.lastSeenAt)}` : ''}
                </p>
              </div>
              {!s.current && (
                <button type="button" className={button} disabled={busy} onClick={() => void revoke(`/api/v1/auth/sessions/${encodeURIComponent(s.id)}`)}>
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {others.length > 0 && (
          <button type="button" className={button} disabled={busy} onClick={() => void revoke('/api/v1/auth/sessions')}>
            Sign out all other sessions
          </button>
        )}
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={async () => {
            const password = await promptDialog({
              title: 'Sign out everywhere',
              message: 'This signs out every device, including this one. Enter your current password to continue.',
              label: 'Current password',
              secret: true,
              confirmText: 'Sign out everywhere',
            });
            if (!password) return;
            setBusy(true);
            setError(null);
            try {
              const res = await fetch('/api/v1/auth/logout-all', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password }),
              });
              if (!res.ok) {
                const json = (await res.json().catch(() => ({}))) as { error?: { message: string } };
                throw new Error(json.error?.message ?? 'Could not sign out everywhere.');
              }
              window.location.reload();
            } catch (err) {
              setError(plainErrorMessage(err, 'Could not sign out everywhere.'));
              setBusy(false);
            }
          }}
        >
          Sign out everywhere
        </button>
      </div>
    </section>
  );
}
