/** Tools → Broken links: the weekly inside/outside link report, run-now, and replace everywhere. */
import { counted } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { Link2Off, Play } from 'lucide-react';
import { confirmDialog, promptDialog } from './Dialog';
import { adminDateTime } from '../admin-dates';

export interface BrokenLinkItem {
  url: string;
  status: 'ok' | 'broken' | 'blocked' | 'error';
  httpStatus?: number;
  detail?: string;
  posts: Array<{ id: string; title: string }>;
}

export interface LinkReportView {
  checkedAt: string | null;
  checked: number;
  total: number;
  truncated: boolean;
  nextOffset: number;
  broken: BrokenLinkItem[];
  internal: {
    count: number;
    items: Array<{ postId: string; title: string; slug: string; href: string }>;
    scannedPosts: number;
    truncated: boolean;
  };
}

const STATUS_LABEL: Record<BrokenLinkItem['status'], string> = {
  ok: 'Working',
  broken: 'Broken',
  blocked: 'Private address (never requested)',
  error: 'Could not check (temporary)',
};

export function BrokenLinksView({
  report,
  onRun,
  onReplace,
  busy = false,
  message = null,
}: {
  report: LinkReportView | null;
  onRun: () => void;
  onReplace: (from: string) => void;
  busy?: boolean;
  message?: string | null;
}) {
  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Link2Off className="w-5 h-5" aria-hidden="true" /> Broken links
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Links to other sites and to pages on this site are checked once a week, slowly. Private
            addresses are never requested.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onRun}
          className="px-4 py-2 rounded text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 shrink-0 inline-flex items-center gap-1.5"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" /> Check now
        </button>
      </div>

      {message && <p className="text-sm text-slate-300">{message}</p>}

      {!report || !report.checkedAt ? (
        <p className="text-sm text-slate-400">No link check has run yet. Press “Check now” to queue the first one.</p>
      ) : (
        <>
          <p className="text-sm text-slate-300">
            Last checked {adminDateTime(report.checkedAt)}: {report.checked} of {report.total} outside
            addresses
            {report.truncated ? ' (the rest are checked on the next runs; earlier findings stay listed until rechecked)' : ''}; {report.broken.length} need
            attention, {report.internal.count} broken inside links.
          </p>

          {report.broken.length === 0 && report.internal.count === 0 && (
            <p className="text-sm text-emerald-300">Every checked link works.</p>
          )}

          {report.broken.length > 0 && (
            <ul className="space-y-2">
              {report.broken.map((b) => (
                <li key={b.url} className="p-3 rounded bg-slate-950/70 border border-slate-800 text-xs space-y-1">
                  <p className="font-mono text-slate-200 break-all">{b.url}</p>
                  <p className="text-slate-400">
                    {STATUS_LABEL[b.status]}
                    {b.httpStatus ? ` (HTTP ${b.httpStatus})` : ''}
                    {b.detail ? ` — ${b.detail}` : ''}
                  </p>
                  <p className="text-slate-400">On: {b.posts.map((p) => p.title).join(', ') || '—'}</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onReplace(b.url)}
                    className="px-3 py-1.5 rounded text-xs font-semibold text-white bg-slate-700 hover:bg-slate-600 disabled:opacity-50"
                  >
                    Replace everywhere…
                  </button>
                </li>
              ))}
            </ul>
          )}

          {report.internal.count > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-200">Broken links to pages on this site</h3>
              <ul className="space-y-2">
                {report.internal.items.map((i) => (
                  <li key={`${i.postId}-${i.href}`} className="p-3 rounded bg-slate-950/70 border border-slate-800 text-xs">
                    <span className="font-mono text-slate-200 break-all">{i.href}</span>{' '}
                    <span className="text-slate-400">on “{i.title}”</span>
                  </li>
                ))}
              </ul>
              {report.internal.count > report.internal.items.length && (
                <p className="text-xs text-slate-400">
                  Showing {report.internal.items.length} of {report.internal.count}.
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface ReplacePreview {
  applied: boolean;
  links: number;
  posts: Array<{ id: string; title: string; slug: string; count: number }>;
}

export function BrokenLinksCard() {
  const [report, setReport] = useState<LinkReportView | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/v1/tools/broken-links').catch(() => null);
    const json = (await res?.json().catch(() => null)) as { data?: LinkReportView } | null;
    if (json?.data) setReport(json.data);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/tools/broken-links/run', { method: 'POST' });
      const json = (await res.json().catch(() => null)) as { data?: { queued: boolean }; error?: { message?: string } } | null;
      setMessage(
        res.ok
          ? json?.data?.queued
            ? 'Queued. It runs slowly in the background; come back in a few minutes.'
            : 'A check is already queued or running.'
          : json?.error?.message ?? 'That did not work. Try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const replace = async (from: string) => {
    const to = await promptDialog({
      title: 'Replace this link everywhere',
      message: `Pages linking to ${from} will point to the new address instead. You see the pages first.`,
      label: 'New address',
      placeholder: 'https://example.com/page or /page',
      confirmText: 'Show pages',
    });
    if (!to?.trim()) return;
    setBusy(true);
    try {
      const call = async (apply: boolean): Promise<ReplacePreview | null> => {
        const res = await fetch('/api/v1/tools/broken-links/replace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: to.trim(), apply }),
        });
        const json = (await res.json().catch(() => null)) as { data?: ReplacePreview; error?: { message: string } } | null;
        if (!res.ok || !json?.data) {
          setMessage(json?.error?.message ?? 'That did not work. Try again.');
          return null;
        }
        return json.data;
      };
      const preview = await call(false);
      if (!preview) return;
      if (preview.links === 0) {
        setMessage('No page links to that address any more.');
        return;
      }
      const pages = preview.posts.map((p) => p.title).join(', ');
      const yes = await confirmDialog({
        title: 'Replace this link everywhere?',
        message: `${counted(preview.links, 'link')} on ${counted(preview.posts.length, 'page')} (${pages}) will point to ${to.trim()}.`,
        confirmText: 'Replace',
      });
      if (!yes) return;
      const done = await call(true);
      if (done) {
        setMessage(`Replaced ${counted(done.links, 'link')}. Queue a new check to refresh this list.`);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  return <BrokenLinksView report={report} onRun={() => void run()} onReplace={(from) => void replace(from)} busy={busy} message={message} />;
}
