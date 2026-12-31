/** Tools → Storage: disk used by each part of the site, plus where backups go. */
import { counted } from '../ui';
import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { adminDateTime } from '../admin-dates';

interface Usage {
  sections: Array<{ id: string; label: string; files: number; bytes: number }>;
  totalBytes: number;
  truncated: boolean;
  disk: { freeBytes: number; totalBytes: number } | null;
}

interface Destination {
  local: { writable: boolean; backupCount: number; newestAt: string | null };
  offsite: { configured: boolean; sameAsMediaBucket: boolean };
  schedule: { intervalHours: number; retentionCount: number; nextDueAt: string | null; overdue: boolean };
}

const size = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (const next of units.slice(1)) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
};

export function StorageCard() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/v1/tools/storage').catch(() => null);
      const json = (await res?.json().catch(() => null)) as { data?: { usage: Usage } } | null;
      setUsage(json?.data?.usage ?? null);
      // Super-admin only; a 403 simply hides the backup lines.
      const destRes = await fetch('/api/v1/tools/backups/destination').catch(() => null);
      const destJson = (await destRes?.json().catch(() => null)) as { data?: { destination: Destination } } | null;
      setDestination(destRes?.ok ? (destJson?.data?.destination ?? null) : null);
    })();
  }, []);

  if (!usage) return null;
  const schedule = destination?.schedule;
  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
        <HardDrive className="w-5 h-5" aria-hidden="true" /> Storage
      </h2>
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
        {usage.sections.map((section) => (
          <div key={section.id} className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">{section.label}</dt>
            <dd className="text-xl font-bold text-slate-100">{size(section.bytes)}</dd>
            <dd className="text-xs text-slate-400">{counted(section.files, 'file')}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-slate-400">
        Site folder total: {size(usage.totalBytes)}
        {usage.truncated ? ' (at least — too many files to count exactly)' : ''}
        {usage.disk ? ` · ${size(usage.disk.freeBytes)} free of ${size(usage.disk.totalBytes)} on this disk` : ''}.
      </p>
      {destination && schedule && (
        <p className="text-sm text-slate-400">
          Backups: {destination.local.writable ? 'the backups folder can be written to' : 'the backups folder cannot be written to'}
          {' · '}
          {destination.offsite.sameAsMediaBucket
            ? 'the off-site backup bucket is the public media bucket, which is not allowed'
            : destination.offsite.configured
              ? 'each scheduled backup is also copied off-site'
              : 'no off-site copy is set up'}
          {' · '}
          {schedule.intervalHours === 0
            ? 'scheduled backups are off'
            : `scheduled every ${counted(schedule.intervalHours, 'hour')}, keeping ${schedule.retentionCount}`}
          {schedule.overdue ? ' · the newest backup is overdue' : ''}
          {schedule.nextDueAt && !schedule.overdue
            ? ` · next due ${adminDateTime(schedule.nextDueAt)}`
            : ''}
          .
        </p>
      )}
    </div>
  );
}
