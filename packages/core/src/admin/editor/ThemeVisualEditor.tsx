import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import type { Editor } from 'grapesjs';
import { confirmDialog } from '../components/Dialog';
import { ModalKeys } from '../components/ModalKeys';
import { brandStyle, plainErrorMessage } from '../ui';
import { BLOCK_CSS, BLOCKS } from './DesignEditor';
import { joinThemeHtml, linkedThemeCss, splitThemeHtml, VISUAL_CSS_FILE, type ThemeHtmlParts } from './theme-html';

interface ThemeVisualEditorProps {
  slug: string;
  name: string;
  adminColor?: string;
  onClose: () => void;
}

const PLACEHOLDER_CSS = `.mayo-placeholder{border:2px dashed #8b5cf6;padding:28px 16px;text-align:center;color:#6d28d9;background:#f5f3ff;font:600 14px system-ui,sans-serif;border-radius:8px}`;

async function readFile(slug: string, path: string): Promise<string | null> {
  const res = await fetch(`/api/v1/themes/${slug}/files/content?path=${encodeURIComponent(path)}`);
  if (res.status === 404) return null;
  const json = (await res.json()) as { data?: { content: string }; error?: { message: string } };
  if (!res.ok) throw new Error(json.error?.message ?? `Could not open ${path}.`);
  return json.data?.content ?? '';
}

async function writeFile(slug: string, path: string, content: string): Promise<void> {
  const res = await fetch(`/api/v1/themes/${slug}/files/content`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, content }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: { message: string } };
    throw new Error(json.error?.message ?? `Could not save ${path}.`);
  }
}

/** Admin → Themes → Visual edit: edit an HTML template theme's pages visually (super-admins). */
export function ThemeVisualEditor({ slug, name, adminColor, onClose }: ThemeVisualEditorProps) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const partsRef = useRef<ThemeHtmlParts | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [file, setFile] = useState<string>('index.html');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`/api/v1/themes/${slug}/files`);
        const json = (await res.json()) as { data?: { items: Array<{ path: string }> }; error?: { message: string } };
        if (!res.ok) throw new Error(json.error?.message ?? 'Could not list theme files.');
        const html = (json.data?.items ?? []).map((f) => f.path).filter((p) => /\.html?$/i.test(p) && !p.includes('/'));
        setFiles(html);
        if (html.length && !html.includes('index.html')) setFile(html[0]!);
      } catch (err) {
        setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
      }
    })();
  }, [slug]);

  const open = useCallback(
    async (path: string) => {
      setLoading(true);
      setMessage(null);
      try {
        editorRef.current?.destroy();
        editorRef.current = null;
        const [{ default: grapesjs }] = await Promise.all([import('grapesjs'), import('grapesjs/dist/css/grapes.min.css'), import('./grapes-icons.css')]);
        const source = (await readFile(slug, path)) ?? '';
        const parts = splitThemeHtml(source);
        partsRef.current = parts;
        const themeCss = (
          await Promise.all(linkedThemeCss(source).filter((p) => p !== VISUAL_CSS_FILE).map((p) => readFile(slug, p).catch(() => null)))
        )
          .filter(Boolean)
          .join('\n');
        const visualCss = await readFile(slug, VISUAL_CSS_FILE).catch(() => null);
        if (!holderRef.current) return;
        const editor = grapesjs.init({
          container: holderRef.current,
          height: '100%',
          width: 'auto',
          fromElement: false,
          storageManager: false,
          telemetry: false, // the library would send usage data to its maker
          cssIcons: '', // no Font Awesome from a CDN (CSP); own icons in grapes-icons.css
          // Registered as a plugin so the type exists before the body is parsed.
          plugins: [
            (ed: Editor) => {
              // {{content}} and {{navigation}}: visible, movable, but never deleted, copied or edited.
              ed.DomComponents.addType('mayo-placeholder', {
                isComponent: (el: HTMLElement) => (el?.getAttribute?.('data-mayo-placeholder') ? { type: 'mayo-placeholder' } : false),
                model: { defaults: { editable: false, removable: false, copyable: false, droppable: false, traits: [] } },
              });
            },
          ],
          components: parts.body,
          style: visualCss ?? BLOCK_CSS,
        });
        for (const b of BLOCKS) editor.BlockManager.add(b.id, { label: b.label, category: b.category, content: b.content });
        editor.on('load', () => {
          // The theme's own stylesheets, for an accurate preview (not saved by the editor).
          const doc = editor.Canvas.getDocument();
          if (!doc) return;
          const style = doc.createElement('style');
          style.textContent = `${themeCss}\n${PLACEHOLDER_CSS}`;
          doc.head.appendChild(style);
          editor.Commands.run('open-blocks');
        });
        editor.on('update', () => setDirty(true));
        editorRef.current = editor;
        setDirty(false);
      } catch (err) {
        setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
      } finally {
        setLoading(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    void open(file);
  }, [file, open]);

  useEffect(
    () => () => {
      editorRef.current?.destroy();
      editorRef.current = null;
    },
    []
  );

  const switchFile = async (next: string) => {
    if (next === file) return;
    if (dirty && !(await confirmDialog({ title: 'Discard unsaved changes?', message: `Your changes to ${file} are lost.`, confirmText: 'Discard', danger: true }))) return;
    setFile(next);
  };

  const save = async () => {
    const editor = editorRef.current;
    const parts = partsRef.current;
    if (!editor || !parts) return;
    setSaving(true);
    setMessage(null);
    try {
      const css = (editor.getCss({ avoidProtected: true }) ?? '').trim();
      if (css) await writeFile(slug, VISUAL_CSS_FILE, `${css}\n`);
      await writeFile(slug, file, joinThemeHtml(parts, editor.getHtml(), Boolean(css)));
      setDirty(false);
      setMessage({ kind: 'ok', text: `Saved ${file}. HTML themes are live at once; the previous version is in Edit files → Older versions.` });
    } catch (err) {
      setMessage({ kind: 'error', text: plainErrorMessage(err, 'Something went wrong. Try again.') });
    } finally {
      setSaving(false);
    }
  };

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Close without saving?', message: `Your changes to ${file} are lost.`, confirmText: 'Discard', danger: true }))) return;
    onClose();
  };

  return (
    <div className="fixed inset-0 !m-0 z-50 flex flex-col bg-slate-950" role="dialog" aria-modal="true" aria-label={`Visual edit: ${name}`}>
      {/* Escape closes (close() asks about unsaved work), Tab stays inside, focus starts on Close and returns to the opener. */}
      <ModalKeys onClose={() => void close()} askBeforeClose={false} />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-100">Visual edit: {name}</h2>
            <p className="text-[11px] text-slate-400">Click any element to change it, drag blocks from the right. Purple boxes are where posts and the menu appear.</p>
          </div>
          <label className="text-xs text-slate-300">
            <span className="sr-only">Template</span>
            <select value={file} onChange={(e) => void switchFile(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100">
              {files.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void save()} disabled={loading || saving} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50" style={brandStyle(adminColor)}>
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Save className="w-3.5 h-3.5" aria-hidden="true" />}
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" data-autofocus onClick={() => void close()} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800" aria-label="Close visual editor">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      {message && (
        <div role="status" className={`px-4 py-2 text-xs border-b ${message.kind === 'ok' ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30' : 'text-red-300 bg-red-500/10 border-red-500/30'}`}>
          {message.text}
        </div>
      )}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-4 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading {file}…
        </div>
      )}
      <div ref={holderRef} className="flex-1 min-h-0 bg-white" />
    </div>
  );
}
