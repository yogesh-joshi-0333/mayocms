/** Tools → Site health: each check with its status, one sentence and the setting or docs page that fixes it. */
import { useEffect, useState } from 'react';
import { CheckCircle2, HeartPulse, TriangleAlert, XCircle } from 'lucide-react';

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
        Fix: open <a href="/admin/settings" className="text-blue-400 underline hover:text-blue-300">Settings</a>
        {fix === 'SMTP_HOST' ? ' and fill in the email (SMTP) server.' : ' and enter the site address.'}
      </span>
    );
  }
  return (
    <span className="text-slate-400">
      Fix: set <code className="text-slate-200">{fix}</code>
    </span>
  );
}

export function SiteHealthCard() {
  const [health, setHealth] = useState<SiteHealthView | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void fetchSiteHealth().then((h) => {
      setHealth(h);
      setLoaded(true);
    });
  }, []);

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
        <HeartPulse className="w-4 h-4 text-blue-400" /> Site health
      </h2>
      {!loaded ? (
        <p className="text-sm text-slate-400">Checking…</p>
      ) : !health ? (
        <p className="text-sm text-slate-400">Site health could not be read.</p>
      ) : (
        <ul className="space-y-2">
          {health.checks.map((c) => (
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
      )}
    </div>
  );
}
