/** Tools → Site health: each check with its status, one sentence and the setting or docs page that fixes it. */
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, HeartPulse, RefreshCw, TriangleAlert, XCircle } from 'lucide-react';

export interface SiteHealthCheckView {
  id: string;
  status: 'ok' | 'warn' | 'fail';
  message: string;
  fix?: string;
}

export interface SiteHealthView {
  checks: SiteHealthCheckView[];
  status: 'ok' | 'warn' | 'fail';
  problems: number;
}

export async function fetchSiteHealth(): Promise<SiteHealthView | null> {
  try {
    const res = await fetch('/api/v1/tools/site-health');
    if (!res.ok) return null;
    const json = (await res.json()) as { success: boolean; data?: SiteHealthView };
    return json.success && json.data ? json.data : null;
  } catch {
    return null;
  }
}

const STATUS_ORDER: Record<SiteHealthCheckView['status'], number> = { fail: 0, warn: 1, ok: 2 };

/** Problems first, then warnings, then the checks that pass; order inside a group is kept. */
export function sortHealthChecks(checks: SiteHealthCheckView[]): SiteHealthCheckView[] {
  return checks
    .map((check, index) => ({ check, index }))
    .sort((a, b) => STATUS_ORDER[a.check.status] - STATUS_ORDER[b.check.status] || a.index - b.index)
    .map(({ check }) => check);
}

/** "2 problems, 1 warning, 9 checks pass" — only the parts that are not zero. */
export function healthSummary(checks: SiteHealthCheckView[]): string {
  const count = (status: SiteHealthCheckView['status']) => checks.filter((c) => c.status === status).length;
  const parts: string[] = [];
  const fails = count('fail');
  const warns = count('warn');
  const oks = count('ok');
  if (fails > 0) parts.push(`${fails} ${fails === 1 ? 'problem' : 'problems'}`);
  if (warns > 0) parts.push(`${warns} ${warns === 1 ? 'warning' : 'warnings'}`);
  if (oks > 0) parts.push(`${oks} ${oks === 1 ? 'check passes' : 'checks pass'}`);
  return parts.length > 0 ? parts.join(', ') : 'No checks ran.';
}

function FixHint({ fix }: { fix: string }) {
  if (/^https:\/\//.test(fix)) {
    return (
      <a href={fix} target="_blank" rel="noopener noreferrer" className="text-blue-400 underline hover:text-blue-300">
        How to fix
      </a>
    );
  }
  if (['SMTP_HOST', 'SITE_URL'].includes(fix)) {
    return (
      <span className="text-slate-400">
        Fix: open <a href={`/admin/settings?tab=${fix === 'SMTP_HOST' ? 'email' : 'address'}`} className="text-blue-400 underline hover:text-blue-300">Settings</a>
        {fix === 'SMTP_HOST' ? ' and fill in the email (SMTP) server.' : ' and enter the site address.'}
      </span>
    );
  }
  return (
    <span className="text-slate-400">
      Fix: ask whoever runs the server to set <code className="text-slate-200">{fix}</code> in the server settings, then restart Mayo.
    </span>
  );
}

export function SiteHealthCard() {
  const [health, setHealth] = useState<SiteHealthView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    const next = await fetchSiteHealth();
    setHealth(next);
    setLoaded(true);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <HeartPulse className="w-4 h-4 text-blue-400" aria-hidden="true" /> Site health
        </h2>
        <button
          type="button"
          onClick={() => void load()}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs font-medium text-slate-200"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          {refreshing ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {!loaded ? (
        <p className="text-sm text-slate-400" role="status">Checking…</p>
      ) : !health ? (
        <p className="text-sm text-slate-300" role="alert">
          Site health could not be read. Check your connection, then choose “Check again”.
        </p>
      ) : (
        <>
          <p className="text-sm text-slate-300" role="status">
            {health.problems === 0
              ? `Everything looks good: ${healthSummary(health.checks)}.`
              : `${healthSummary(health.checks)}. Problems are listed first.`}
          </p>
          <ul className="space-y-2">
            {sortHealthChecks(health.checks).map((c) => (
              <li key={c.id} className="flex items-start gap-2 text-sm">
                {c.status === 'ok' ? (
                  <CheckCircle2 aria-label="OK" className="w-4 h-4 mt-0.5 text-emerald-400 shrink-0" />
                ) : c.status === 'warn' ? (
                  <TriangleAlert aria-label="Warning" className="w-4 h-4 mt-0.5 text-amber-400 shrink-0" />
                ) : (
                  <XCircle aria-label="Problem" className="w-4 h-4 mt-0.5 text-red-400 shrink-0" />
                )}
                <span className="text-slate-100">
                  {c.message} {c.fix ? <FixHint fix={c.fix} /> : null}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
