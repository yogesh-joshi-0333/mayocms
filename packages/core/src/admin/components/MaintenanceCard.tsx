/**
 * Tools → Maintenance mode: visitors see a holding page while it is on;
 * signed-in admins keep working. An optional end time turns it off by
 * itself so a forgotten switch cannot close a site for good.
 */
import { useCallback, useEffect, useState } from 'react';
import { Wrench } from 'lucide-react';
import { adminDateTime } from '../admin-dates';
import { failureMessage } from '../ui';

/** What GET and PUT /api/v1/tools/maintenance answer. */
export interface MaintenanceState {
  /** Visitors are turned away: by this switch, a planned window or an update. */
  active: boolean;
  /** This switch is on. */
  manual: boolean;
  message?: string;
  endsAt?: number;
}

export function maintenanceSummary(state: MaintenanceState): string {
  if (!state.active) return 'It is off now.';
  if (!state.manual) return 'It is on now because of a planned window or an update, and ends by itself.';
  return `It is on now${state.endsAt ? ` until ${adminDateTime(state.endsAt)}` : ''}.`;
}

const FAILED = 'That did not work. Nothing was changed; try again.';

export function MaintenanceCard() {
  const [state, setState] = useState<MaintenanceState | null>(null);
  const [message, setMessage] = useState('');
  const [duration, setDuration] = useState('0');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/v1/tools/maintenance').catch(() => null);
    const json = res?.ok ? ((await res.json().catch(() => null)) as { data?: MaintenanceState } | null) : null;
    if (json?.data) {
      setState(json.data);
      setMessage(json.data.message ?? '');
    } else {
      setNotice('Maintenance state could not be loaded. Reload this page to try again.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async (enabled: boolean) => {
    setBusy(true);
    setNotice(null);
    const minutes = Number(duration);
    const res = await fetch('/api/v1/tools/maintenance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled,
        message: message.trim(),
        ...(enabled && minutes > 0 ? { durationMinutes: minutes } : {}),
      }),
    }).catch(() => null);
    const json = res?.ok ? ((await res.json().catch(() => null)) as { data?: MaintenanceState } | null) : null;
    setBusy(false);
    if (!json?.data) {
      setNotice(res && !res.ok ? await failureMessage(res, FAILED) : FAILED);
      return;
    }
    setState(json.data);
    if (enabled && minutes > 0 && !json.data.endsAt) {
      setNotice('Maintenance is on, but this server did not confirm an automatic end time. Turn it off here when you are done.');
    } else {
      setNotice(enabled
        ? (json.data.endsAt ? `Maintenance is on until ${adminDateTime(json.data.endsAt)}.` : 'Maintenance is on.')
        : 'Maintenance is off. Visitors can see the site again.');
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
        <Wrench className="w-5 h-5" aria-hidden="true" /> Maintenance mode
      </h2>
      <p className="text-sm text-slate-400">
        While this is on, visitors see a holding page and signed-in admins keep working.
        {state ? ` ${maintenanceSummary(state)}` : ''}
      </p>
      <div>
        <label htmlFor="maintenance-message" className="block text-xs font-semibold text-slate-400 mb-1.5">
          Message for visitors (optional)
        </label>
        <input
          id="maintenance-message"
          type="text"
          maxLength={300}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Back soon — we are making improvements."
          className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
        />
      </div>
      <div>
        <label htmlFor="maintenance-duration" className="block text-xs font-semibold text-slate-400 mb-1.5">
          Turn off by itself after
        </label>
        <select
          id="maintenance-duration"
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          className="px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
        >
          <option value="0">Never — I will turn it off</option>
          <option value="30">30 minutes</option>
          <option value="60">1 hour</option>
          <option value="240">4 hours</option>
          <option value="1440">1 day</option>
        </select>
      </div>
      {notice && <p role="status" className="text-sm text-slate-300">{notice}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || state?.manual === true} onClick={() => void save(true)}
          className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50">
          Turn maintenance on
        </button>
        <button type="button" disabled={busy || state?.manual !== true} onClick={() => void save(false)}
          className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50">
          Turn maintenance off
        </button>
      </div>
    </div>
  );
}
