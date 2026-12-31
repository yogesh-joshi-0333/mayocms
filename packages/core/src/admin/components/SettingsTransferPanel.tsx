/**
 * Settings → Export & history (Super Admin): download a settings file (secrets never included),
 * import one with a dry-run diff first, reset to defaults, and revert a past change.
 * The server checks the permission again on every route.
 */
import { useEffect, useState } from 'react';
import { counted, brandStyle } from '../ui';
import { confirmDialog } from './Dialog';
import { adminDateTime } from '../admin-dates';

interface DiffItem {
  scope: string;
  key: string;
  from: unknown;
  to: unknown;
}

interface HistoryItem {
  id: string;
  at: string;
  action: string;
  diff: DiffItem[];
}

const BUTTON = 'px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50';
const GHOST = 'px-3 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-medium disabled:opacity-50';

export function SettingsTransferPanel({ adminColor }: { adminColor?: string }) {
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ file: unknown; diff: DiffItem[] } | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [preview, setPreview] = useState<{ id: string; items: DiffItem[] } | null>(null);

  const call = async <T,>(path: string, init?: RequestInit): Promise<T | null> => {
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/settings${path}`, init);
      const json = (await res.json()) as { data?: T; error?: { message?: string } };
      if (res.ok && json.data !== undefined) return json.data;
      setStatus({ ok: false, text: json.error?.message ?? 'The request failed.' });
    } catch {
      setStatus({ ok: false, text: 'Could not reach the server.' });
    } finally {
      setBusy(false);
    }
    return null;
  };
  const post = (path: string, body?: unknown) =>
    call<{ diff: DiffItem[]; skippedLocked?: string[] }>(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const loadHistory = async () => {
    const items = await call<HistoryItem[]>('/history');
    if (items) setHistory(items);
  };
  useEffect(() => {
    void loadHistory();
    // Runs once when the tab opens.
  }, []);

  const download = async () => {
    const file = await call<unknown>('/export');
    if (!file) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mayo-settings.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatus({ ok: true, text: 'Settings file downloaded. Passwords and secret keys are never in it.' });
  };

  const pickFile = async (picked: File | undefined) => {
    if (!picked) return;
    setStatus(null);
    let file: unknown;
    try {
      file = JSON.parse(await picked.text()) as unknown;
    } catch {
      setStatus({ ok: false, text: 'That file is not JSON, so it is not a settings file.' });
      return;
    }
    const preview = await call<{ diff: DiffItem[] }>('/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, dryRun: true }),
    });
    if (preview) setPending({ file, diff: preview.diff });
  };

  const applyImport = async () => {
    if (!pending) return;
    const result = await post('/import', { file: pending.file });
    if (!result) return;
    setPending(null);
    setStatus({
      ok: true,
      text: `Imported: ${counted(result.diff.length, 'setting')} changed.${result.skippedLocked?.length ? ` Skipped, set in the environment: ${result.skippedLocked.join(', ')}.` : ''} Reload the page to see the new values.`,
    });
    await loadHistory();
  };

  const reset = async () => {
    if (!(await confirmDialog({ title: 'Reset settings to defaults?', message: 'The mail and storage accounts are cleared and their saved passwords forgotten. The history below keeps a way back for the other settings.', confirmText: 'Reset settings', danger: true }))) return;
    const result = await post('/reset');
    if (!result) return;
    setStatus({ ok: true, text: `Settings reset to defaults (${result.diff.length} changed). Reload the page to see them.` });
    await loadHistory();
  };

  const showPreview = async (item: HistoryItem) => {
    const result = await call<{ revertWouldChange: DiffItem[] }>(`/history/${item.id}/diff`);
    if (result) setPreview({ id: item.id, items: result.revertWouldChange });
  };

  const revert = async (item: HistoryItem) => {
    if (!(await confirmDialog({ title: 'Put back earlier settings?', message: `The settings from before this ${item.action} (${adminDateTime(item.at)}) are restored.`, confirmText: 'Put back' }))) return;
    const result = await post(`/history/${item.id}/revert`);
    if (!result) return;
    setStatus({ ok: true, text: `Reverted (${counted(result.diff.length, 'setting')} changed). Reload the page to see them.` });
    await loadHistory();
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 className="text-base font-semibold text-slate-100">Export, import and history</h2>
        <p className="text-sm text-slate-400 mt-1">
          A settings file holds the site settings and the saved server settings. Passwords and secret keys are
          never in it. Changing the mail or storage account (import, reset or revert) forgets that account's saved password, so enter it again afterwards. The same file works with{' '}
          <code className="font-mono text-slate-200">mayo config:export</code> and{' '}
          <code className="font-mono text-slate-200">mayo config:import</code>.
        </p>
      </div>

      {status && (
        <div className={`p-3.5 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {status.text}
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-center">
        <button type="button" disabled={busy} onClick={() => void download()} className={BUTTON} style={brandStyle(adminColor)}>
          Download settings file
        </button>
        <label className={`${GHOST} cursor-pointer`}>
          Import a settings file…
          <input
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import a settings file"
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
        </label>
        <button type="button" disabled={busy} onClick={() => void reset()} className={GHOST}>
          Reset to defaults
        </button>
      </div>

      {pending && (
        <div className="rounded border border-slate-700 bg-slate-950 p-4 space-y-3">
          <p className="text-sm text-slate-200">
            {pending.diff.length ? 'Importing would change:' : 'Nothing would change: the file matches the current settings.'}
          </p>
          {pending.diff.length > 0 && (
            <ul className="text-xs font-mono text-slate-300 space-y-1">
              {pending.diff.map((d) => (
                <li key={`${d.scope}:${d.key}`}>{d.scope}:{d.key}: {JSON.stringify(d.from)} → {JSON.stringify(d.to)}</li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy || !pending.diff.length} onClick={() => void applyImport()} className={BUTTON} style={brandStyle(adminColor)}>
              Import these settings
            </button>
            <button type="button" disabled={busy} onClick={() => setPending(null)} className={GHOST}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-slate-200 mb-2">History</h3>
        {history.length === 0 ? (
          <p className="text-sm text-slate-400">No import, reset or revert yet. Each one is recorded here with a way back.</p>
        ) : (
          <ul className="space-y-2">
            {history.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
                <span className="capitalize">{item.action}</span>
                <span className="text-slate-400">{adminDateTime(item.at)}</span>
                <span className="text-slate-400">({item.diff.length} changed)</span>
                <button type="button" disabled={busy} onClick={() => void showPreview(item)} className={GHOST}>
                  What would putting back change?
                </button>
                <button type="button" disabled={busy} onClick={() => void revert(item)} className={GHOST}>
                  Put back settings from before
                </button>
                {preview?.id === item.id && (
                  <span className="w-full text-xs font-mono text-slate-400">
                    {preview.items.length
                      ? preview.items.map((d) => `${d.scope}:${d.key}: ${JSON.stringify(d.from)} \u2192 ${JSON.stringify(d.to)}`).join('; ')
                      : 'Nothing: current settings already match the snapshot from before this change.'}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
