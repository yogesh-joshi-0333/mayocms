/**
 * Tools → Support bundle: one copyable text block for a support request,
 * assembled only from the names-only checks the server already returns
 * (site health, hosting, database, backups, jobs). No setting values, no
 * content and no secrets ever enter it (task 164; backup destination state
 * for task 165).
 */
import { useCallback, useEffect, useState } from 'react';
import { ClipboardCopy, Download, LifeBuoy } from 'lucide-react';

interface Check { id?: string; name?: string; label?: string; status?: string; detail?: string; message?: string }

export interface SupportBundleInput {
  generatedAt: string;
  health?: { checks?: Check[] } | null;
  hosting?: { checks?: Check[] } | null;
  database?: Record<string, unknown> | null;
  backups?: Array<{ fileName?: string; createdAt?: string }> | null;
  jobs?: { total?: number; byStatus?: Record<string, number>; oldestPendingAgeSeconds?: number | null } | null;
}

const checkLines = (title: string, checks: Check[] | undefined): string[] => [
  title,
  ...(checks?.length
    ? checks.map((c) => `- [${c.status ?? 'info'}] ${c.name ?? c.label ?? c.id ?? 'check'}: ${c.detail ?? c.message ?? ''}`.trimEnd())
    : ['- (not available)']),
  '',
];

/** Plain-text bundle. Only the fields named here are copied, whatever else the API sent. */
export function buildSupportBundleText(input: SupportBundleInput): string {
  const lines: string[] = [`Support bundle generated ${input.generatedAt}`, ''];
  lines.push(...checkLines('Site health', input.health?.checks));
  lines.push(...checkLines('Hosting', input.hosting?.checks));
  const db = input.database ?? {};
  lines.push('Database');
  for (const key of ['dialect', 'version', 'latencyMs', 'ok', 'slowQueryMs']) {
    if (db[key] !== undefined) lines.push(`- ${key}: ${String(db[key])}`);
  }
  if (lines[lines.length - 1] === 'Database') lines.push('- (not available)');
  lines.push('');
  const backups = input.backups ?? [];
  const newest = backups.map((b) => b.createdAt ?? '').filter(Boolean).sort().pop();
  lines.push('Backups', `- kept: ${backups.length}`, `- newest: ${newest ?? 'none'}`, '');
  const jobs = input.jobs;
  lines.push('Background jobs');
  if (jobs) {
    lines.push(`- total: ${jobs.total ?? 0}`);
    for (const [status, n] of Object.entries(jobs.byStatus ?? {})) lines.push(`- ${status}: ${n}`);
    if (jobs.oldestPendingAgeSeconds != null) lines.push(`- oldest waiting: ${jobs.oldestPendingAgeSeconds}s`);
  } else lines.push('- (not available)');
  return lines.join('\n');
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) return null;
  const json = (await res.json().catch(() => null)) as { data?: unknown } | null;
  return json?.data ?? null;
}

export function SupportBundleCard() {
  const [text, setText] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [health, hosting, database, backups, jobs] = await Promise.all([
      fetchJson('/api/v1/tools/site-health'),
      fetchJson('/api/v1/tools/hosting'),
      fetchJson('/api/v1/tools/database'),
      fetchJson('/api/v1/tools/backups'),
      fetchJson('/api/v1/tools/jobs/stats'),
    ]);
    if (!health && !hosting && !database) {
      setMessage('The support bundle could not be loaded. Check your connection and reload this page.');
      return;
    }
    setText(buildSupportBundleText({
      generatedAt: new Date().toISOString(),
      health: health as SupportBundleInput['health'],
      hosting: hosting as SupportBundleInput['hosting'],
      database: database as SupportBundleInput['database'],
      backups: (backups as { items?: SupportBundleInput['backups'] } | null)?.items ?? null,
      jobs: (jobs as { stats?: SupportBundleInput['jobs'] } | null)?.stats ?? null,
    }));
  }, []);

  useEffect(() => { void load(); }, [load]);

  const copy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied. Paste it into your support request.');
    } catch {
      setMessage('Copy did not work in this browser. Select the text below and copy it by hand.');
    }
  };

  const download = () => {
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'support-bundle.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <LifeBuoy className="w-5 h-5" aria-hidden="true" /> Support bundle
        </h2>
        <div className="flex gap-2">
          <button type="button" onClick={() => void copy()} disabled={!text}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50">
            <ClipboardCopy className="w-3.5 h-3.5" aria-hidden="true" /> Copy
          </button>
          <button type="button" onClick={download} disabled={!text}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-800 text-slate-100 disabled:opacity-50">
            <Download className="w-3.5 h-3.5" aria-hidden="true" /> Download
          </button>
        </div>
      </div>
      <p className="text-sm text-slate-400">
        One text block with health, hosting, database, backup and job checks for a support request.
        It holds check names and results only — never setting values, content or secrets.
      </p>
      {message && <p role="status" className="text-sm text-slate-300">{message}</p>}
      {text && (
        <pre tabIndex={0} role="region" aria-label="Support bundle text" className="max-h-64 overflow-auto rounded-md border border-slate-800 p-3 text-xs text-slate-300 whitespace-pre-wrap">{text}</pre>
      )}
    </div>
  );
}
