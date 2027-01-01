/** Tools → Background jobs: queue health, failed jobs with their error, retry and "run now". */
import { counted, failureMessage } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { ListChecks, Pause, Play, RotateCcw } from 'lucide-react';
import { BusyButton } from './BusyButton';
import { adminDateTime } from '../admin-dates';

interface Job {
  id: string;
  type: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'dead';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  updatedAt: string;
  payload?: unknown;
  queue?: string;
  priority?: number;
  runAt?: string;
  createdAt?: string;
}

const STATUS_LABEL: Record<Job['status'], string> = {
  pending: 'Waiting',
  running: 'Running',
  completed: 'Done',
  failed: 'Failed (will retry)',
  dead: 'Gave up',
};

interface ScheduledTask {
  id: string;
  label: string;
  description: string;
  cron: string;
  enabled: boolean;
  timeZone: string;
  nextRunAt: string | null;
  queuedRunAt: string | null;
  lastRunAt: string | null;
}

interface RecurringJob {
  type: string;
  label: string;
  description: string;
  status: 'pending' | 'running' | 'not-scheduled';
  nextRunAt: string | null;
  lastCompletedAt?: string | null;
  overdue?: boolean;
}

interface Heartbeat {
  status: 'never' | 'fresh' | 'stale';
  ageSeconds: number | null;
  ok: boolean | null;
}

interface CronStatus {
  secretConfigured: boolean;
  cron: Heartbeat;
  worker: Heartbeat;
}

interface JobHistory {
  retentionDays: number;
  expiredCompleted: number;
  completedTotal: number;
}

interface PausedType {
  type: string;
  since: string;
  reason: string;
}

interface JobStats {
  total: number;
  byStatus: Record<Job['status'], number>;
  byType?: Array<{ type: string; total: number; pending: number; failed: number; dead: number }>;
  byQueue?: Array<{ queue: string; total: number; pending: number; running: number; completed: number; failed: number; dead: number }>;
  oldestPendingAgeSeconds: number | null;
  alertThresholdMinutes?: number;
  oldestPendingAlert?: boolean;
  oldestRunningAgeSeconds?: number | null;
  stuckRunning?: number;
  paused?: boolean;
  pauseReason?: string;
}

interface FailureGroup { type: string; failed: number; dead: number; lastAt: string; lastError: string | null }

interface RetryPolicy {
  defaultMaxAttempts: number;
  backoffCapSeconds: number;
  deadNoticeHours: number;
}

function ageText(seconds: number): string {
  if (seconds < 90) return 'under a minute';
  if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 172_800) return `${Math.round(seconds / 3600)} hours`;
  return `${Math.round(seconds / 86_400)} days`;
}

export function JobsCard() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [stats, setStats] = useState<JobStats | null>(null);
  const [scheduled, setScheduled] = useState<ScheduledTask[]>([]);
  const [cron, setCron] = useState<CronStatus | null>(null);
  const [history, setHistory] = useState<JobHistory | null>(null);
  const [retryPolicy, setRetryPolicy] = useState<RetryPolicy | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [inspected, setInspected] = useState<Job | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [recurring, setRecurring] = useState<RecurringJob[]>([]);
  const [failures, setFailures] = useState<FailureGroup[]>([]);
  const [pausedTypes, setPausedTypes] = useState<PausedType[]>([]);
  const [pauseType, setPauseType] = useState('');

  const load = useCallback(async () => {
    const [res, statsRes, pausedRes] = await Promise.all([
      fetch('/api/v1/tools/jobs'),
      fetch('/api/v1/tools/jobs/stats'),
      fetch('/api/v1/tools/jobs/paused-types'),
    ]);
    const json = (await res.json().catch(() => null)) as { data?: { items: Job[] } } | null;
    setLoadError(res.ok && json?.data ? null : 'The background jobs could not be loaded. Check your connection and reload this page.');
    setJobs(json?.data?.items ?? []);
    const statsJson = (await statsRes.json().catch(() => null)) as { data?: { stats: JobStats; retryPolicy?: RetryPolicy } } | null;
    setStats(statsJson?.data?.stats ?? null);
    const [failRes, recRes, cronRes, historyRes, scheduledRes] = await Promise.all([
      fetch('/api/v1/tools/jobs/failures?days=7').catch(() => null),
      fetch('/api/v1/tools/jobs/recurring').catch(() => null),
      fetch('/api/v1/tools/cron').catch(() => null),
      fetch('/api/v1/tools/jobs/history-retention').catch(() => null),
      fetch('/api/v1/tools/jobs/scheduled').catch(() => null),
    ]);
    const scheduledJson = (await scheduledRes?.json().catch(() => null)) as { data?: { items: ScheduledTask[] } } | null;
    setScheduled(scheduledJson?.data?.items ?? []);
    const failJson = (await failRes?.json().catch(() => null)) as { data?: { items: FailureGroup[] } } | null;
    setFailures(failJson?.data?.items ?? []);
    const recJson = (await recRes?.json().catch(() => null)) as { data?: { items: RecurringJob[] } } | null;
    setRecurring(recJson?.data?.items ?? []);
    const cronJson = (await cronRes?.json().catch(() => null)) as { data?: CronStatus } | null;
    setCron(cronJson?.data ?? null);
    const historyJson = (await historyRes?.json().catch(() => null)) as { data?: JobHistory } | null;
    setHistory(historyJson?.data ?? null);
    const pausedJson = (await pausedRes.json().catch(() => null)) as { data?: { types: PausedType[] } } | null;
    setPausedTypes(pausedJson?.data?.types ?? []);
    setRetryPolicy(statsJson?.data?.retryPolicy ?? null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Whole-queue counts from the stats endpoint; the job list itself is capped,
  // so counting it would under-report on a busy site.
  const count = (s: Job['status']) => stats?.byStatus[s] ?? jobs.filter((j) => j.status === s).length;
  const problems = jobs.filter((j) => j.status === 'failed' || j.status === 'dead');

  // The clock tasks and the recurring jobs overlap: show each once.
  const extra = recurring.filter((r) => !scheduled.some((t) => t.id === r.type));
  const late = new Set(recurring.filter((r) => r.overdue).map((r) => r.type));

  const inspect = async (id: string) => {
    if (inspected?.id === id) { setInspected(null); return; }
    const res = await fetch(`/api/v1/tools/jobs/${id}`);
    const json = (await res.json().catch(() => null)) as { data?: { job: Job } } | null;
    setInspected(json?.data?.job ?? null);
    if (!json?.data?.job) setMessage('That job could not be loaded. It may have been removed.');
  };

  const runRecurring = async (job: RecurringJob) => {
    const res = await fetch(`/api/v1/tools/jobs/recurring/${encodeURIComponent(job.type)}/run`, { method: 'POST' }).catch(() => null);
    setMessage(
      res?.ok
        ? `${job.label}: queued to run now.`
        : res?.status === 409
          ? `${job.label} is already running.`
          : res
            ? await failureMessage(res, 'That did not work. Try again.')
            : 'That did not work. Check your connection and try again.'
    );
    await load();
  };

  const pauseOne = async () => {
    const type = pauseType.trim();
    if (!type) return;
    const res = await fetch('/api/v1/tools/jobs/paused-types', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type }),
    });
    setMessage(res.ok ? `Paused ${type}. Other kinds of job keep running.` : await failureMessage(res, 'That kind of job could not be paused. Check the name.'));
    if (res.ok) setPauseType('');
    await load();
  };

  const resumeOne = async (type: string) => {
    const res = await fetch(`/api/v1/tools/jobs/paused-types/${encodeURIComponent(type)}`, { method: 'DELETE' });
    setMessage(res.ok ? `Resumed ${type}.` : await failureMessage(res, 'That did not work. Try again.'));
    await load();
  };

  const act = async (url: string, done: string, body?: unknown) => {
    try {
      const res = await fetch(url, body === undefined ? { method: 'POST' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setMessage(res.ok ? done : await failureMessage(res, 'That did not work. Nothing was changed. Try again.'));
    } catch {
      setMessage('That did not work. Check your connection and try again.');
    }
    await load();
  };

  const when = (iso: string | null, timeZone: string) =>
    iso
      ? new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
      : 'never';

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const retrySelected = async () => {
    const ids = problems.filter((j) => selected.has(j.id)).map((j) => j.id).slice(0, 100);
    if (ids.length === 0) return;
    const res = await fetch('/api/v1/tools/jobs/retry-bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const json = (await res.json().catch(() => null)) as {
      data?: { retried: string[]; skipped: unknown[]; notFound: string[] };
      error?: { message?: string };
    } | null;
    if (res.ok && json?.data) {
      const left = json.data.skipped.length + json.data.notFound.length;
      setMessage(`${counted(json.data.retried.length, 'job')} queued again.${left ? ` ${left} could not be retried (already running, finished, or gone).` : ''}`);
      setSelected(new Set());
    } else {
      setMessage(json?.error?.message ?? 'That did not work. Try again.');
    }
    await load();
  };

  const togglePause = async () => {
    const paused = !(stats?.paused ?? false);
    const res = await fetch('/api/v1/tools/jobs/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused }),
    });
    setMessage(res.ok
      ? paused
        ? 'Automatic jobs are paused. “Run waiting jobs now” still runs them by hand.'
        : 'Automatic jobs are running again.'
      : await failureMessage(res, 'That did not work. Try again.'));
    await load();
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <ListChecks className="w-5 h-5" aria-hidden="true" /> Background jobs
        </h2>
        <span className="inline-flex flex-wrap gap-2">
          <BusyButton
            type="button"
            onClick={() => togglePause()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
          >
            {stats?.paused
              ? <><Play className="w-3.5 h-3.5" aria-hidden="true" /> Resume automatic jobs</>
              : <><Pause className="w-3.5 h-3.5" aria-hidden="true" /> Pause automatic jobs</>}
          </BusyButton>
          <BusyButton
            type="button"
            onClick={() => act('/api/v1/tools/jobs/process', 'Waiting jobs were run.')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" /> Run waiting jobs now
          </BusyButton>
        </span>
      </div>
      <p className="text-sm text-slate-400">Work Mayo does by itself: publishing scheduled posts, sending emails and webhooks, tidying up. A job that fails is tried again before it gives up.</p>
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
        {(['pending', 'running', 'completed', 'failed', 'dead'] as const).map((s) => (
          <div key={s} className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">{STATUS_LABEL[s]}</dt>
            <dd className="text-xl font-bold text-slate-100">{count(s)}</dd>
          </div>
        ))}
      </dl>
      {stats && stats.byStatus.pending > 0 && stats.oldestPendingAgeSeconds !== null && (
        <p className="text-sm text-slate-400">Oldest waiting job has waited {ageText(stats.oldestPendingAgeSeconds)}.</p>
      )}
      {stats?.oldestPendingAlert && (
        <p role="alert" className="text-sm font-semibold text-amber-300">
          A background job has been waiting longer than {stats.alertThresholdMinutes} minutes. The worker may be stopped — try “Run waiting jobs now”, and check the failed jobs below.
        </p>
      )}
      {loadError && <p role="alert" className="text-sm text-red-300">{loadError}</p>}
      {stats && stats.byStatus.running > 0 && stats.oldestRunningAgeSeconds != null && (
        <p className="text-sm text-slate-400">Longest running job has run for {ageText(stats.oldestRunningAgeSeconds)}.</p>
      )}
      {(stats?.stuckRunning ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-amber-300">
          <span>{counted(stats!.stuckRunning!, 'job')} may be stuck: running far longer than any job should, probably cut off by a restart.</span>
          <BusyButton
            type="button"
            onClick={() => act('/api/v1/tools/jobs/recover-stale', 'Stuck jobs were handed back to the queue.')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Recover stuck jobs
          </BusyButton>
        </div>
      )}
      {stats?.paused && (
        <p className="text-sm text-amber-300">
          Automatic jobs are paused{stats.pauseReason ? `: ${stats.pauseReason}` : ''}. Scheduled posts, emails and webhooks wait until you resume.
        </p>
      )}
      {cron && (
        <p className="text-sm text-slate-400">
          {cron.worker.status !== 'never'
            ? `Built-in worker last ran ${ageText(cron.worker.ageSeconds ?? 0)} ago${cron.worker.ok === false ? ' and did not finish cleanly' : ''}.`
            : cron.cron.status === 'never'
              ? 'Scheduled work has not run yet. If your host wakes Mayo with a scheduler, check that it calls the jobs address.'
              : `Host scheduler last ran ${ageText(cron.cron.ageSeconds ?? 0)} ago${cron.cron.status === 'stale' ? ' — that is longer than expected, check your host scheduler' : ''}${cron.cron.ok === false ? ' and did not finish cleanly' : ''}.`}
        </p>
      )}
      {message && <p role="status" className="text-sm text-slate-300">{message}</p>}
      {failures.length > 0 && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-200">Failures in the last 7 days, by kind</h3>
          <ul className="text-xs text-slate-400 space-y-1">
            {failures.map((f) => (
              <li key={f.type}>
                <span className="font-semibold text-slate-200">{f.type}</span>: {f.failed} failed, {f.dead} gave up, last {adminDateTime(f.lastAt)}
                {f.lastError ? <span className="font-mono text-red-300 break-all"> — {f.lastError}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {problems.length > 0 && (
        <>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={problems.every((j) => selected.has(j.id))}
              onChange={(e) => setSelected(e.target.checked ? new Set(problems.map((j) => j.id)) : new Set())}
            />
            Select all failed
          </label>
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => void retrySelected()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 text-xs font-semibold disabled:opacity-50"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" /> Retry selected ({problems.filter((j) => selected.has(j.id)).length})
          </button>
        </div>
        <ul className="space-y-2">
          {problems.map((j) => (
            <li key={j.id} className="p-3 rounded-md border border-slate-800 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-100 inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${j.type} job for bulk retry`}
                    checked={selected.has(j.id)}
                    onChange={() => toggle(j.id)}
                  />
                  {j.type} <span className="font-normal text-slate-400">· {STATUS_LABEL[j.status]} · {j.attempts}/{j.maxAttempts} tries</span>
                </span>
                <span className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-expanded={inspected?.id === j.id}
                  onClick={() => void inspect(j.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold"
                >
                  {inspected?.id === j.id ? 'Hide details' : 'Details'}
                </button>
                <BusyButton
                  type="button"
                  onClick={() => act(`/api/v1/tools/jobs/${j.id}/retry`, 'Job queued again.')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" /> Retry
                </BusyButton>
                </span>
              </div>
              {inspected?.id === j.id && (
                <div className="space-y-1 text-slate-400">
                  <p>Queued {inspected.createdAt ?? '—'} · next run {inspected.runAt ?? '—'} · queue {inspected.queue ?? 'default'} · priority {inspected.priority ?? 0}</p>
                  <pre className="whitespace-pre-wrap break-all font-mono">{JSON.stringify(inspected.payload ?? {}, null, 2)}</pre>
                  <p>Secret-looking values are hidden.</p>
                </div>
              )}
              {j.lastError && <p className="font-mono text-red-300 break-all">{j.lastError}</p>}
            </li>
          ))}
        </ul>
        </>
      )}
      {scheduled.length + extra.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-100">Automatic tasks</h3>
          <p className="text-xs text-slate-400">
            If the server was off, a missed task runs once when it comes back.
          </p>
          <ul className="space-y-2">
            {scheduled.map((t) => (
              <li key={t.id} className="p-3 rounded-md border border-slate-800 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">
                    {t.label}{' '}
                    <span className="font-normal text-slate-400">
                      · {t.enabled ? `next ${when(t.queuedRunAt ?? t.nextRunAt, t.timeZone)}` : 'off'} · last run{' '}
                      {when(t.lastRunAt, t.timeZone)}
                    </span>
                    {t.enabled && late.has(t.id) && <span className="text-amber-300"> · overdue</span>}
                  </span>
                  <span className="inline-flex gap-1.5">
                    <BusyButton
                      type="button"
                      aria-label={`Run now: ${t.label}`}
                      onClick={() =>
                        act(`/api/v1/tools/jobs/scheduled/${encodeURIComponent(t.id)}/run`, `${t.label} was queued.`)
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold"
                    >
                      <Play className="w-3 h-3" aria-hidden="true" /> Run now
                    </BusyButton>
                    <BusyButton
                      type="button"
                      aria-label={`${t.enabled ? 'Disable' : 'Enable'} ${t.label}`}
                      onClick={() =>
                        act(
                          `/api/v1/tools/jobs/scheduled/${encodeURIComponent(t.id)}/enable`,
                          t.enabled ? `${t.label} is off.` : `${t.label} is on.`,
                          { enabled: !t.enabled }
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold"
                    >
                      {t.enabled ? 'Disable' : 'Enable'}
                    </BusyButton>
                  </span>
                </div>
                <p className="text-slate-400">{t.description}</p>
              </li>
            ))}
            {extra.map((job) => (
              <li key={job.type} className="p-3 rounded-md border border-slate-800 text-xs flex items-center justify-between gap-3">
                <span>
                  <span className="font-semibold text-slate-100">{job.label}</span>{' '}
                  <span className="text-slate-400">
                    {job.status === 'running'
                      ? '· running now'
                      : job.nextRunAt
                        ? `· next run ${adminDateTime(job.nextRunAt)}`
                        : '· not scheduled (running it now restarts the schedule)'}
                  </span>
                  {job.overdue && <span className="text-amber-300 font-semibold"> · overdue</span>}
                  <span className="block text-slate-400 mt-0.5">{job.description}</span>
                </span>
                <button
                  type="button"
                  disabled={job.status === 'running'}
                  onClick={() => void runRecurring(job)}
                  aria-label={`Run now: ${job.label}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold disabled:opacity-50 shrink-0"
                >
                  <Play className="w-3 h-3" aria-hidden="true" /> Run now
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="rounded-md border border-slate-800 p-3 space-y-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-100">Technical details</summary>
      {retryPolicy && (
        <p className="text-sm text-slate-400">
          New jobs get {retryPolicy.defaultMaxAttempts} {retryPolicy.defaultMaxAttempts === 1 ? 'try' : 'tries'}, waiting at most{' '}
          {retryPolicy.backoffCapSeconds} seconds between tries
          {retryPolicy.deadNoticeHours === 0
            ? '; no mail when a job gives up.'
            : `; admins are mailed at most every ${counted(retryPolicy.deadNoticeHours, 'hour')} when a job gives up.`}{' '}
          Change this under Settings → Writing.
        </p>
      )}
      {history && (
        <p className="text-sm text-slate-400">
          {history.retentionDays === 0
            ? `Finished jobs are kept forever (${history.completedTotal} in history).`
            : `Finished jobs are kept ${history.retentionDays} days (${history.completedTotal} in history${history.expiredCompleted > 0 ? `, ${history.expiredCompleted} past that` : ''}).`}
          {history.expiredCompleted > 0 && (
            <BusyButton
              type="button"
              onClick={() => act('/api/v1/tools/jobs/history-retention/run', 'Old finished jobs were deleted.')}
              className="ml-2 inline-flex items-center px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 text-xs font-semibold"
            >
              Delete old history now
            </BusyButton>
          )}
        </p>
      )}
      {stats?.byType && stats.byType.length > 0 && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Background jobs by type">
          <table className="w-full text-sm">
            <caption className="text-left text-slate-400 text-xs pb-2">Jobs by type</caption>
            <thead>
              <tr className="text-left text-slate-400 text-xs">
                <th scope="col" className="py-1 pr-3 font-medium">Type</th>
                <th scope="col" className="py-1 pr-3 font-medium">Total</th>
                <th scope="col" className="py-1 pr-3 font-medium">Waiting</th>
                <th scope="col" className="py-1 pr-3 font-medium">Failed</th>
                <th scope="col" className="py-1 font-medium">Gave up</th>
              </tr>
            </thead>
            <tbody>
              {stats.byType.slice(0, 8).map((t) => (
                <tr key={t.type} className="border-t border-slate-800">
                  <td className="py-1.5 pr-3 font-mono text-xs text-slate-200">{t.type}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{t.total}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{t.pending}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{t.failed}</td>
                  <td className="py-1.5 text-slate-300">{t.dead}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {stats?.byQueue && stats.byQueue.length > 1 && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Background jobs by queue">
          <table className="w-full text-sm">
            <caption className="text-left text-slate-400 text-xs pb-2">Jobs by queue</caption>
            <thead>
              <tr className="text-left text-slate-400 text-xs">
                <th scope="col" className="py-1 pr-3 font-medium">Queue</th>
                <th scope="col" className="py-1 pr-3 font-medium">Total</th>
                <th scope="col" className="py-1 pr-3 font-medium">Waiting</th>
                <th scope="col" className="py-1 pr-3 font-medium">Running</th>
                <th scope="col" className="py-1 pr-3 font-medium">Failed</th>
                <th scope="col" className="py-1 font-medium">Gave up</th>
              </tr>
            </thead>
            <tbody>
              {stats.byQueue.slice(0, 8).map((q) => (
                <tr key={q.queue} className="border-t border-slate-800">
                  <td className="py-1.5 pr-3 font-mono text-xs text-slate-200">{q.queue}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{q.total}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{q.pending}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{q.running}</td>
                  <td className="py-1.5 pr-3 text-slate-300">{q.failed}</td>
                  <td className="py-1.5 text-slate-300">{q.dead}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <BusyButton type="button" onClick={() => act('/api/v1/tools/jobs/purge-completed', 'Finished jobs were cleared.')}
          className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">
          Clear finished jobs
        </BusyButton>
        <BusyButton type="button" onClick={() => act('/api/v1/tools/jobs/purge-dead', 'Jobs that gave up were cleared.')}
          className="px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100">
          Clear jobs that gave up
        </BusyButton>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium text-slate-200">Paused kinds of job</p>
        {pausedTypes.length === 0 ? (
          <p className="text-sm text-slate-400">None. Pause one kind (for example a failing webhook delivery) without stopping the rest; running waiting jobs by hand still runs it.</p>
        ) : (
          <ul className="space-y-2">
            {pausedTypes.map((t) => (
              <li key={t.type} className="flex items-center justify-between gap-2 p-3 rounded-md border border-slate-800 text-xs">
                <span className="text-slate-100">{t.type}{t.reason ? <span className="text-slate-400"> · {t.reason}</span> : null}</span>
                <BusyButton type="button" onClick={() => resumeOne(t.type)} className="px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold">Resume</BusyButton>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="jobs-pause-type">Kind of job to pause</label>
          <input
            id="jobs-pause-type"
            value={pauseType}
            onChange={(e) => setPauseType(e.target.value)}
            placeholder="kind of job, e.g. webhook:deliver"
            className="px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs"
          />
          <BusyButton type="button" onClick={() => pauseOne()} className="px-3 py-1.5 rounded-full bg-slate-800 text-slate-100 text-xs font-semibold">Pause this kind</BusyButton>
        </div>
      </div>
      </details>
    </div>
  );
}
