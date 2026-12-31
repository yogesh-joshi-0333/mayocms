import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpCircle, CheckCircle2, History, Loader2, RefreshCw, Undo2 } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import { formatSiteDateTime } from '../../shared/site-date';
import { confirmDialog } from '../components/Dialog';
import type { SiteBrandingSettings } from '../types';
import { CapabilityNote, useHosting } from '../hooks-hosting';

type Status = 'idle' | 'update-requested' | 'rollback-requested' | 'installing' | 'pending-health' | 'healthy' | 'rolling-back' | 'rolled-back' | 'failed';

interface UpdatesData {
  notice: {
    current: string;
    latest: string | null;
    updateAvailable: boolean;
    notes?: string;
    changelogUrl?: string;
    note?: string;
    canUpdateInPlace: boolean;
    supervised: boolean;
  };
  state: { status: Status; from?: string; to?: string; message?: string; requested?: { kind: string; version?: string }; deadline?: number };
  snapshots: Array<{ id: string; from: string; createdAt: number; hasDatabaseBackup: boolean }>;
  canAct: boolean;
}

const BUSY: Status[] = ['update-requested', 'rollback-requested', 'installing', 'pending-health', 'rolling-back'];
/** How long to keep waiting for Mayo to come back after it was asked to restart. */
const RESTART_PATIENCE_MS = 4 * 60 * 1000;

const STEP_TEXT: Record<string, string> = {
  'update-requested': 'Waiting for Mayo to stop and start the update. Your site goes offline for a minute or two.',
  'rollback-requested': 'Waiting for Mayo to stop and go back to the earlier version.',
  installing: 'Backing up and installing the new version…',
  'pending-health': 'The new version is starting. Mayo checks that it works and goes back by itself if it does not.',
  'rolling-back': 'Putting the earlier version back…',
};

export function UpdatesView({ settings }: { settings: SiteBrandingSettings }) {
  const { capabilities: hosting } = useHosting();
  const [data, setData] = useState<UpdatesData | null>(null);
  const [error, setError] = useState('');
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState('');
  const wasBusy = useRef(false);

  const load = useCallback(async (refresh = false) => {
    try {
      const res = await fetch(`/api/v1/tools/updates${refresh ? '?refresh=1' : ''}`);
      if (res.status === 403) {
        setError('Only the site owner can update or roll back Mayo. Ask them to sign in and open this screen.');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { success: boolean; data?: UpdatesData };
      if (json.success && json.data) {
        setData(json.data);
        if (refresh) {
          const n = json.data.notice;
          if (!n.latest) setNotice(n.note ?? 'Mayo could not look for a new version. Try again later.');
          else setNotice(n.updateAvailable ? `Mayo ${n.latest} is ready to install.` : `You have the latest version (${n.current}).`);
        }
        setError('');
        setOfflineSince(null);
      }
    } catch (err) {
      // The server is restarting during an update: keep trying, and say so.
      setOfflineSince((t) => t ?? Date.now());
      setError(plainErrorMessage(err, 'Mayo could not be reached.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const busy = data ? BUSY.includes(data.state.status) : false;
  const waiting = busy || offlineSince !== null;

  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  // Tell the person how it ended once the work is over.
  useEffect(() => {
    if (busy) wasBusy.current = true;
    else if (wasBusy.current && data) {
      wasBusy.current = false;
      if (data.state.status === 'healthy') setNotice(`Mayo is now on version ${data.notice.current}.`);
      else if (data.state.status === 'rolled-back') setNotice(data.state.message ? `Mayo went back to the earlier version. ${data.state.message}` : 'Mayo is back on the earlier version.');
      else if (data.state.status === 'failed') setNotice('The update failed and Mayo could not go back by itself. Run mayo update:status on the server.');
      else if (data.state.message) setNotice(data.state.message);
    }
  }, [busy, data]);

  const call = async (path: string, body: unknown): Promise<boolean> => {
    setBusyAction(true);
    setNotice('');
    try {
      const res = await fetch(`/api/v1/tools/updates/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        setError(json.error?.message ?? `The request failed (HTTP ${res.status}).`);
        return false;
      }
      setError('');
      await load();
      return true;
    } catch (err) {
      setError(plainErrorMessage(err, 'That did not work. Nothing was changed.'));
      return false;
    } finally {
      setBusyAction(false);
    }
  };

  const update = async () => {
    if (!data) return;
    const ok = await confirmDialog({
      title: `Update to Mayo ${data.notice.latest}?`,
      message: 'Mayo backs up your database, then updates. Your site is offline for a minute or two. If the new version does not start, Mayo goes back to this one by itself.',
      confirmText: 'Update now',
    });
    if (ok) await call('install', {});
  };

  const rollback = async (id: string, from: string, restoreDatabase: boolean) => {
    const ok = await confirmDialog({
      title: `Go back to Mayo ${from}?`,
      message: restoreDatabase
        ? 'Your content and settings go back to how they were before the update. Anything you added or changed since then is lost. Your site is offline for a minute or two.'
        : 'Mayo goes back to the earlier version and keeps your current content. If the newer version changed the database, the older one may not work with it. Your site is offline for a minute or two.',
      confirmText: restoreDatabase ? 'Go back and restore the database' : 'Go back, keep my content',
      danger: restoreDatabase,
    });
    if (ok) await call('rollback', { snapshotId: id, restoreDatabase });
  };

  if (error && !data) {
    return (
      <div className="rounded-3xl glass p-6" role="alert">
        <p className="text-slate-100">{error}</p>
        <p className="text-sm text-slate-400 mt-1">Mayo keeps trying by itself. You can also try again now.</p>
        <button type="button" onClick={() => void load(true)} className="mt-4 px-4 py-2 rounded-lg bg-slate-100 text-slate-900 text-sm font-semibold">
          Try again
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex items-center gap-2 text-slate-300" role="status">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading…
      </div>
    );
  }

  const { notice: n, state, snapshots, canAct } = data;
  const offlineTooLong = offlineSince !== null && Date.now() - offlineSince > RESTART_PATIENCE_MS;

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-50 flex items-center gap-2">
            <ArrowUpCircle className="w-6 h-6" aria-hidden="true" /> Updates
          </h1>
          <p className="text-sm text-slate-300 mt-1">Update Mayo in one click, and go back to an earlier version if you need to.</p>
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={waiting}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" /> Check for updates
        </button>
      </div>

      {error && !waiting && (
        <div role="alert" className="rounded-3xl glass p-4 text-sm text-red-300">
          {error}
        </div>
      )}
      {notice && !waiting && (
        <div role="status" className="rounded-3xl glass p-4 text-sm text-slate-100 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" /> {notice}
        </div>
      )}

      {waiting && (
        <div role="status" aria-live="polite" className="rounded-3xl glass p-6 flex items-start gap-3">
          <Loader2 className="w-5 h-5 animate-spin shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-sm text-slate-100">
            <p className="font-semibold">
              {offlineSince !== null ? 'Mayo is restarting…' : 'Working on it…'}
            </p>
            <p className="text-slate-300 mt-1">
              {offlineSince !== null
                ? offlineTooLong
                  ? 'Mayo has been offline for more than 4 minutes. Check the server. If an update just ran, Mayo goes back by itself when the new version does not start.'
                  : 'The site is offline for a moment. This page reconnects by itself.'
                : (STEP_TEXT[state.status] ?? 'Please wait.')}
            </p>
          </div>
        </div>
      )}

      <section className="rounded-3xl glass p-6" aria-labelledby="current-version">
        <h2 id="current-version" className="text-sm font-semibold text-slate-300">Installed version</h2>
        <p className="text-3xl font-extrabold text-slate-50 mt-1">Mayo {n.current}</p>
        {n.updateAvailable && n.latest ? (
          <div className="mt-4 space-y-3">
            <p className="text-slate-100">
              <span className="font-semibold">Version {n.latest} is available.</span>
            </p>
            {n.notes && <p className="text-sm text-slate-300 whitespace-pre-line">{n.notes}</p>}
            {n.changelogUrl && (
              <a href={n.changelogUrl} target="_blank" rel="noreferrer" className="text-sm text-blue-400 underline">
                View changelog
              </a>
            )}
            {canAct ? (
              <div>
                <button
                  type="button"
                  onClick={() => void update()}
                  disabled={waiting || busyAction}
                  style={brandStyle(settings.adminColor)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-sm font-semibold disabled:opacity-50"
                >
                  <ArrowUpCircle className="w-4 h-4" aria-hidden="true" /> Update to {n.latest}
                </button>
              </div>
            ) : hosting && !hosting.updates.available && hosting.diskless ? (
              <CapabilityNote cap={hosting.updates} docsUrl={hosting.docsUrl} />
            ) : (
              <div className="text-sm text-slate-300 space-y-1">
                <p>
                  {n.canUpdateInPlace
                    ? 'This site was installed from the package but is not running under Mayo\'s supervisor, so it cannot restart itself. Start it with mayo start, or update from the server:'
                    : 'This site runs from a git clone. Update it from the server:'}
                </p>
                <pre className="rounded-md bg-slate-800 text-slate-100 px-3 py-2 overflow-x-auto"><code>{n.canUpdateInPlace ? 'mayo update' : 'git pull\nnpm install\nnpm run build'}</code></pre>
              </div>
            )}
          </div>
        ) : (
          <p className="text-slate-300 mt-3">
            {n.latest === null && n.note ? n.note : 'You are on the latest version.'}
          </p>
        )}
      </section>

      <section className="rounded-3xl glass p-6" aria-labelledby="earlier-versions">
        <h2 id="earlier-versions" className="text-lg font-bold text-slate-50 flex items-center gap-2">
          <History className="w-5 h-5" aria-hidden="true" /> Earlier versions
        </h2>
        {snapshots.length === 0 ? (
          <p className="text-sm text-slate-300 mt-2">After an update, the version you were on is kept here, so you can go back to it.</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-700">
            {snapshots.map((snap) => (
              <li key={snap.id} className="py-3 flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <p className="font-semibold text-slate-100">Mayo {snap.from}</p>
                  <p className="text-xs text-slate-400">Saved {formatSiteDateTime(snap.createdAt, settings)}</p>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => void rollback(snap.id, snap.from, false)}
                    disabled={!canAct || waiting || busyAction}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 disabled:opacity-50"
                  >
                    <Undo2 className="w-4 h-4" aria-hidden="true" /> Go back, keep my content
                  </button>
                  {snap.hasDatabaseBackup && (
                    <button
                      type="button"
                      onClick={() => void rollback(snap.id, snap.from, true)}
                      disabled={!canAct || waiting || busyAction}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-semibold text-red-300 bg-slate-800 disabled:opacity-50"
                    >
                      <Undo2 className="w-4 h-4" aria-hidden="true" /> Go back and restore the database
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!canAct && snapshots.length > 0 && (
          <p className="text-xs text-slate-400 mt-3">To go back from the server instead, run <code>mayo update:rollback &lt;version-id&gt;</code> (see <code>mayo update:status</code>).</p>
        )}
      </section>
    </div>
  );
}
