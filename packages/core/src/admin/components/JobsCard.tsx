/** Tools → Background jobs: queue health, failed jobs with their error, retry and "run now". */
import { useCallback, useEffect, useState } from 'react';
import { ListChecks, Play, RotateCcw } from 'lucide-react';

interface Job {
  id: string;
  type: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'dead';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  updatedAt: string;
}

const STATUS_LABEL: Record<Job['status'], string> = {
  pending: 'Waiting',
  running: 'Running',
  completed: 'Done',
  failed: 'Failed (will retry)',
  dead: 'Gave up',
};

export function JobsCard() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/v1/tools/jobs');
    const json = (await res.json().catch(() => null)) as { data?: { items: Job[] } } | null;
    setJobs(json?.data?.items ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const count = (s: Job['status']) => jobs.filter((j) => j.status === s).length;
  const problems = jobs.filter((j) => j.status === 'failed' || j.status === 'dead');

  const act = async (url: string, done: string) => {
    const res = await fetch(url, { method: 'POST' });
    setMessage(res.ok ? done : 'That did not work. Try again.');
    await load();
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <ListChecks className="w-5 h-5" aria-hidden="true" /> Background jobs
        </h2>
        <button
          type="button"
          onClick={() => void act('/api/v1/tools/jobs/process', 'Waiting jobs were run.')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" /> Run waiting jobs now
        </button>
      </div>
      <p className="text-sm text-slate-400">Work Mayo does in the background, such as sending webhooks. Jobs retry automatically before giving up.</p>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
        {(['pending', 'completed', 'failed', 'dead'] as const).map((s) => (
          <div key={s} className="rounded-md border border-slate-800 p-3">
            <dt className="text-slate-400 text-xs">{STATUS_LABEL[s]}</dt>
            <dd className="text-xl font-bold text-slate-100">{count(s)}</dd>
          </div>
        ))}
      </dl>
      {message && <p role="status" className="text-sm text-slate-300">{message}</p>}
      {problems.length > 0 && (
        <ul className="space-y-2">
          {problems.map((j) => (
            <li key={j.id} className="p-3 rounded-md border border-slate-800 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-100">
                  {j.type} <span className="font-normal text-slate-400">· {STATUS_LABEL[j.status]} · {j.attempts}/{j.maxAttempts} tries</span>
                </span>
                <button
                  type="button"
                  onClick={() => void act(`/api/v1/tools/jobs/${j.id}/retry`, 'Job queued again.')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-800 text-slate-100 font-semibold"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" /> Retry
                </button>
              </div>
              {j.lastError && <p className="font-mono text-red-300 break-all">{j.lastError}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
