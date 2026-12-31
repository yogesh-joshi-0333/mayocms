import { useCallback, useEffect, useState } from 'react';
import { confirmDialog } from '../components/Dialog';
import { FileCode2, Hammer, History, Loader2, Save, X } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import { BusyButton } from '../components/BusyButton';
import { ModalKeys } from '../components/ModalKeys';
import { adminDateTime } from '../admin-dates';

/** The scanner is a heuristic (SECURITY.md, "The upload scanner is advisory"); do not promise more. */
const SAVE_SCAN_NOTE =
  'checked by the security scanner (a heuristic, not a guarantee): saves with critical findings are refused.';

interface ThemeFile {
  path: string;
  size: number;
}

interface ThemeFileEditorProps {
  slug: string;
  name: string;
  /** 'astro' themes need one build after editing; HTML template themes are live on save. */
  type: string;
  adminColor?: string;
  onClose: () => void;
}

/** Admin → Themes → Edit files. The server enforces every rule (super-admin, paths, scan, rebuild). */
export function ThemeFileEditor({ slug, name, type, adminColor, onClose }: ThemeFileEditorProps) {
  const [files, setFiles] = useState<ThemeFile[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [building, setBuilding] = useState(false);
  const [needsBuild, setNeedsBuild] = useState(false);
  const isAstro = type === 'astro';
  const [backups, setBackups] = useState<Array<{ id: string; createdAt: string; wasNew: boolean }> | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string; log?: string } | null>(null);
  const dirty = current !== null && content !== saved;

  const loadFiles = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/themes/${slug}/files`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not list theme files.');
      setFiles(json.data.items as ThemeFile[]);
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const openFile = async (path: string) => {
    if (dirty && !(await confirmDialog({ title: 'Discard unsaved changes?', message: `Your changes to ${current} are lost.`, confirmText: 'Discard', danger: true }))) return;
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/themes/${slug}/files/content?path=${encodeURIComponent(path)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not open the file.');
      setCurrent(path);
      setBackups(null);
      setContent(json.data.content);
      setSaved(json.data.content);
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    }
  };

  const save = async () => {
    if (!current) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/themes/${slug}/files/content`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: current, content }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMessage({ kind: 'error', text: json.error?.message ?? 'Save failed.', log: json.error?.log });
        return;
      }
      setSaved(content);
      if (json.data.needsBuild) setNeedsBuild(true);
      setMessage({
        kind: 'ok',
        text: json.data.needsBuild
          ? 'Saved (previous version backed up). When you have finished editing, click Build to apply your changes.'
          : 'Saved and live. The previous version was backed up.',
      });
      void loadFiles();
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    } finally {
      setSaving(false);
    }
  };

  const build = async () => {
    if (dirty && !(await confirmDialog({ title: 'Build without your unsaved changes?', message: 'This file has unsaved changes that will not be in the build. Save first to include them.', confirmText: 'Build anyway' }))) return;
    setBuilding(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/v1/themes/${slug}/rebuild`, { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        setMessage({ kind: 'error', text: json.error?.code === 'THEME_BUILD_BUSY' ? json.error.message : `Build failed; the site keeps the previous version. ${json.error?.message ?? ''}`, log: json.error?.log });
        return;
      }
      setNeedsBuild(false);
      setMessage({ kind: 'ok', text: 'Built. If this theme is active, the live site now uses your changes.' });
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    } finally {
      setBuilding(false);
    }
  };

  const toggleBackups = async () => {
    if (!current) return;
    if (backups) {
      setBackups(null);
      return;
    }
    try {
      const res = await fetch(`/api/v1/themes/${slug}/files/backups?path=${encodeURIComponent(current)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not load older versions.');
      setBackups(json.data.items);
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    }
  };

  const restore = async (backupId: string, createdAt: string) => {
    if (!current) return;
    if (!(await confirmDialog({ title: 'Restore this older version?', message: `The version from before the save of ${adminDateTime(createdAt)} is put back. The current version is backed up first.`, confirmText: 'Restore' }))) return;
    try {
      const res = await fetch(`/api/v1/themes/${slug}/files/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: current, backup: backupId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message ?? 'Restore failed.');
      const again = await fetch(`/api/v1/themes/${slug}/files/content?path=${encodeURIComponent(current)}`);
      const againJson = await again.json();
      setContent(againJson.data.content);
      setSaved(againJson.data.content);
      setBackups(null);
      if (json.data.needsBuild) setNeedsBuild(true);
      setMessage({ kind: 'ok', text: json.data.needsBuild ? 'Older version restored. Click Build to apply it.' : 'Older version restored and live.' });
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    }
  };

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Close without saving?', message: `Your changes to ${current} are lost.`, confirmText: 'Discard', danger: true }))) return;
    onClose();
  };

  return (
    <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-stretch justify-center p-4" role="dialog" aria-modal="true" aria-label={`Edit files of ${name}`}>
            <ModalKeys onClose={() => void close()} />
      <div className="flex flex-col w-full max-w-6xl rounded-md border border-slate-700 bg-slate-950 overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800">
          <div>
            <h2 className="text-sm font-bold text-slate-100">Edit files: {name}</h2>
            <p className="text-[11px] text-slate-400">
              {isAstro
                ? `Every save is backed up and ${SAVE_SCAN_NOTE} Edit as many files as you need, then click Build once.`
                : `Every save is backed up and ${SAVE_SCAN_NOTE} Changes are live at once.`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!dirty || saving}
              onClick={() => void save()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50"
              style={brandStyle(adminColor)}
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Save className="w-3.5 h-3.5" aria-hidden="true" />}
              {saving ? 'Saving…' : 'Save'}
            </button>
            {isAstro && (
              <button
                type="button"
                disabled={building || saving}
                onClick={() => void build()}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border disabled:opacity-50 ${needsBuild ? 'text-amber-200 border-amber-500/50 bg-amber-500/10' : 'text-slate-200 border-slate-700 bg-slate-800'}`}
              >
                {building ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Hammer className="w-3.5 h-3.5" aria-hidden="true" />}
                {building ? 'Building… (up to a minute)' : needsBuild ? 'Build (changes waiting)' : 'Build'}
              </button>
            )}
            <button type="button" onClick={() => void close()} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800" aria-label="Close editor">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {message && (
          <div className={`px-4 py-2 text-xs border-b ${message.kind === 'ok' ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30' : 'text-red-300 bg-red-500/10 border-red-500/30'}`} role="status">
            {message.text}
            {message.log && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap bg-slate-950/80 p-2 rounded">{message.log}</pre>}
          </div>
        )}

        <div className="flex flex-1 min-h-0">
          <nav className="w-64 shrink-0 border-r border-slate-800 overflow-auto py-2" aria-label="Theme files">
            {loading ? (
              <div className="flex items-center gap-2 px-3 text-xs text-slate-400"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…</div>
            ) : (
              files.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => void openFile(f.path)}
                  className={`w-full flex items-center gap-2 px-3 py-1 text-left text-xs font-mono truncate ${current === f.path ? 'bg-slate-800 text-white' : 'text-slate-300 hover:bg-slate-900'}`}
                  title={f.path}
                >
                  <FileCode2 className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  <span className="truncate">{f.path}</span>
                </button>
              ))
            )}
          </nav>
          <div className="flex-1 min-w-0 flex flex-col">
            {current ? (
              <>
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-mono text-slate-400 border-b border-slate-800">
                  <span>
                    {current}
                    {dirty && <span className="ml-2 text-amber-300">● unsaved</span>}
                  </span>
                  <button type="button" onClick={() => void toggleBackups()} className="inline-flex items-center gap-1 font-sans text-slate-300 hover:text-white">
                    <History className="w-3.5 h-3.5" aria-hidden="true" /> {backups ? 'Hide older versions' : 'Older versions'}
                  </button>
                </div>
                {backups && (
                  <ul className="max-h-40 overflow-auto border-b border-slate-800 text-xs" aria-label="Older versions">
                    {backups.length === 0 && <li className="px-3 py-2 text-slate-500">No older versions of this file yet.</li>}
                    {backups.map((b) => (
                      <li key={b.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-slate-300">
                        <span>Before the save of {adminDateTime(b.createdAt)}</span>
                        {b.wasNew ? (
                          <span className="text-slate-500">file was created then</span>
                        ) : (
                          <BusyButton type="button" onClick={() => restore(b.id, b.createdAt)} className="text-slate-100 underline">
                            Restore
                          </BusyButton>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                      e.preventDefault();
                      if (dirty) void save();
                    }
                  }}
                  spellCheck={false}
                  aria-label={`Content of ${current}`}
                  className="flex-1 w-full resize-none bg-slate-950 text-slate-100 font-mono text-xs leading-5 p-3 outline-none"
                />
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500">Choose a file on the left to edit it.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
