/** Tools → Planned maintenance, diagnostics bundle and audit-log retention. */
import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Download, ScrollText } from 'lucide-react';
import { confirmDialog } from './Dialog';
import { BusyButton } from './BusyButton';
import { adminDateTime } from '../admin-dates';

interface MaintenanceState {
  active: boolean;
  manual: boolean;
  scheduled: { startsAt: string; endsAt: string; message: string; activeNow: boolean } | null;
}

interface Retention {
  days: number;
  source: string;
  total: number;
  expired: number;
  purged?: number;
}

const BUTTON = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50';
const INPUT = 'px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';

export function OpsCard() {
  const [maintenance, setMaintenance] = useState<MaintenanceState | null>(null);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [message, setMessage] = useState('');
  const [retention, setRetention] = useState<Retention | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [m, r] = await Promise.all([
      fetch('/api/v1/tools/maintenance').then((res) => res.json().catch(() => null)).catch(() => null),
      fetch('/api/v1/tools/audit-retention').then((res) => res.json().catch(() => null)).catch(() => null),
    ]);
    setMaintenance((m as { data?: MaintenanceState } | null)?.data ?? null);
    setRetention((r as { data?: Retention } | null)?.data ?? null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const schedule = async () => {
    if (!startsAt || !endsAt) {
      setNote('Choose a start and an end for the planned window.');
      return;
    }
    const res = await fetch('/api/v1/tools/maintenance/schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        ...(message.trim() ? { message: message.trim() } : {}),
      }),
    });
    const json = (await res.json().catch(() => null)) as { data?: MaintenanceState; error?: { message?: string } } | null;
    if (res.ok && json?.data) {
      setMaintenance(json.data);
      setNote('Maintenance window planned. Visitors see the holding page only inside it.');
    } else {
      setNote(json?.error?.message ?? 'That window could not be planned.');
    }
  };

  const clearSchedule = async () => {
    const res = await fetch('/api/v1/tools/maintenance/schedule', { method: 'DELETE' });
    const json = (await res.json().catch(() => null)) as { data?: MaintenanceState } | null;
    if (json?.data) setMaintenance(json.data);
    setNote(res.ok ? 'Planned maintenance window cancelled.' : 'That did not work. Try again.');
  };

  const runRetention = async () => {
    if (!retention) return;
    if (!(await confirmDialog({
      title: 'Purge old audit entries?',
      message: `${retention.expired} entr${retention.expired === 1 ? 'y' : 'ies'} older than ${retention.days} days will be deleted for good.`,
      confirmText: 'Purge',
      danger: true,
    }))) return;
    const res = await fetch('/api/v1/tools/audit-retention/run', { method: 'POST' });
    const json = (await res.json().catch(() => null)) as { data?: Retention } | null;
    if (json?.data) {
      setRetention(json.data);
      setNote(`Purged ${json.data.purged ?? 0} old audit entries.`);
    } else {
      setNote('That did not work. Try again.');
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-5">
      <div className="space-y-3">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <CalendarClock className="w-5 h-5" aria-hidden="true" /> Planned maintenance
        </h2>
        <p className="text-sm text-slate-400">
          Plan a window ahead: visitors see the holding page only inside it, and it ends by itself.
          {maintenance?.active && !maintenance.scheduled?.activeNow ? ' Maintenance is on now.' : ''}
          {maintenance?.scheduled
            ? ` Planned: ${adminDateTime(maintenance.scheduled.startsAt)} to ${adminDateTime(maintenance.scheduled.endsAt)}${maintenance.scheduled.activeNow ? ' (running now)' : ''}.`
            : ' No window is planned.'}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-slate-400 space-y-1">
            <span className="block">Starts</span>
            <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
          </label>
          <label className="text-xs text-slate-400 space-y-1">
            <span className="block">Ends</span>
            <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
          </label>
          <label className="text-xs text-slate-400 space-y-1">
            <span className="block">Message for visitors (optional)</span>
            <input type="text" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={300} className={INPUT} />
          </label>
          <BusyButton type="button" onClick={() => schedule()} className={BUTTON}>Plan window</BusyButton>
          {maintenance?.scheduled && (
            <BusyButton type="button" onClick={() => clearSchedule()} className={BUTTON}>Cancel plan</BusyButton>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
          <ScrollText className="w-4 h-4" aria-hidden="true" /> Audit log retention
        </h3>
        <p className="text-sm text-slate-400">
          {retention
            ? retention.days === 0
              ? `Entries are kept forever (${retention.source}); ${retention.total} stored. Change it in Settings → Writing.`
              : `Entries are kept ${retention.days} days (${retention.source}); ${retention.total} stored, ${retention.expired} past retention. Change it in Settings → Writing.`
            : 'Loading…'}
        </p>
        {retention && retention.days > 0 && retention.expired > 0 && (
          <BusyButton type="button" onClick={() => runRetention()} className={BUTTON}>
            Purge {retention.expired} old entries now
          </BusyButton>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-bold text-slate-100">Diagnostics bundle</h3>
        <p className="text-sm text-slate-400">
          A text file for support: versions, setting names, health and job state. Secrets are scrubbed and no file paths are included.
        </p>
        <a href="/api/v1/tools/diagnostics/bundle" download="mayo-diagnostics.txt" className={BUTTON}>
          <Download className="w-3.5 h-3.5" aria-hidden="true" /> Download diagnostics
        </a>
      </div>

      {note && <p role="status" className="text-sm text-slate-300">{note}</p>}
    </div>
  );
}
