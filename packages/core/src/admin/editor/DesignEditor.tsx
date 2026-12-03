import { useEffect, useRef, useState } from 'react';
import { Loader2, Save, X } from 'lucide-react';
import type { Editor } from 'grapesjs';
import { confirmDialog } from '../components/Dialog';
import { brandStyle } from '../ui';
import type { MediaAsset } from '../types';

export interface DesignValue {
  id: string;
  html: string;
  css: string;
  project: Record<string, unknown> | null;
}

interface DesignEditorProps {
  value: DesignValue;
  adminColor?: string;
  /** Heading shown in the top bar. */
  title?: string;
  /** Keep the editor open after saving (full-page tab). */
  stayOpenOnSave?: boolean;
  onSave: (value: DesignValue) => void;
  onClose: () => void;
}

/** Ready-made sections people drag onto the page. Plain HTML + classes; styled in BLOCK_CSS. */
export const BLOCKS: Array<{ id: string; label: string; category: string; content: string }> = [
  { id: 'section', label: 'Section', category: 'Layout', content: '<section class="m-section"><h2>Section title</h2><p>Write something here.</p></section>' },
  { id: 'cols-2', label: '2 columns', category: 'Layout', content: '<div class="m-row"><div class="m-col"><h3>Left</h3><p>Text</p></div><div class="m-col"><h3>Right</h3><p>Text</p></div></div>' },
  { id: 'cols-3', label: '3 columns', category: 'Layout', content: '<div class="m-row"><div class="m-col"><h3>One</h3><p>Text</p></div><div class="m-col"><h3>Two</h3><p>Text</p></div><div class="m-col"><h3>Three</h3><p>Text</p></div></div>' },
  { id: 'spacer', label: 'Spacer', category: 'Layout', content: '<div class="m-spacer"></div>' },
  { id: 'hero', label: 'Hero', category: 'Sections', content: '<section class="m-hero"><h1>Big headline</h1><p>A short sentence about what you offer.</p><a class="m-btn" href="/contact">Get in touch</a></section>' },
  { id: 'features', label: 'Features', category: 'Sections', content: '<section class="m-section"><h2>Why choose us</h2><div class="m-row"><div class="m-card"><h3>Fast</h3><p>Explain the benefit.</p></div><div class="m-card"><h3>Secure</h3><p>Explain the benefit.</p></div><div class="m-card"><h3>Simple</h3><p>Explain the benefit.</p></div></div></section>' },
  { id: 'cta', label: 'Call to action', category: 'Sections', content: '<section class="m-cta"><h2>Ready to start?</h2><p>Tell visitors what to do next.</p><a class="m-btn" href="/contact">Contact us</a></section>' },
  { id: 'quote', label: 'Testimonial', category: 'Sections', content: '<blockquote class="m-quote"><p>"Working with them was a pleasure."</p><footer>Name, Company</footer></blockquote>' },
  { id: 'heading', label: 'Heading', category: 'Basic', content: '<h2>Heading</h2>' },
  { id: 'text', label: 'Text', category: 'Basic', content: '<p>Click to edit this text.</p>' },
  { id: 'image', label: 'Image', category: 'Basic', content: { type: 'image' } as unknown as string },
  { id: 'button', label: 'Button', category: 'Basic', content: '<a class="m-btn" href="/">Button</a>' },
  { id: 'list', label: 'List', category: 'Basic', content: '<ul><li>First item</li><li>Second item</li></ul>' },
];

export const BLOCK_CSS = `
.m-section{padding:48px 24px;max-width:1100px;margin:0 auto}
.m-hero{padding:80px 24px;text-align:center;background:#f4f4f5}
.m-hero h1{font-size:44px;line-height:1.1;margin:0 0 16px}
.m-row{display:flex;flex-wrap:wrap;gap:24px}
.m-col,.m-card{flex:1 1 220px}
.m-card{padding:24px;border:1px solid #e4e4e7;border-radius:12px}
.m-btn{display:inline-block;padding:12px 22px;border-radius:10px;background:#111113;color:#fff;text-decoration:none;font-weight:600}
.m-cta{padding:56px 24px;text-align:center;background:#111113;color:#fff}
.m-cta .m-btn{background:#fff;color:#111113}
.m-quote{margin:24px auto;max-width:700px;padding:24px;border-left:4px solid #111113;font-size:20px}
.m-spacer{height:48px}
img{max-width:100%;height:auto}
`;

/** Full-screen visual editor for one design block (GrapesJS, loaded only when opened). */
export function DesignEditor({ value, adminColor, title = 'Visual design', onSave, onClose }: DesignEditorProps) {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [{ default: grapesjs }] = await Promise.all([import('grapesjs'), import('grapesjs/dist/css/grapes.min.css')]);
        if (cancelled || !holderRef.current) return;
        let assets: Array<{ src: string; name: string }> = [];
        try {
          const res = await fetch('/api/v1/media?limit=100');
          const json = (await res.json()) as { data?: { items: MediaAsset[] } };
          assets = (json.data?.items ?? [])
            .filter((m) => m.mimeType.startsWith('image/'))
            .map((m) => ({ src: m.variants.large ?? m.url, name: m.altText || m.originalName }));
        } catch {
          // the editor still works; images can be added by URL
        }
        const editor = grapesjs.init({
          container: holderRef.current,
          height: '100%',
          width: 'auto',
          fromElement: false,
          storageManager: false,
          assetManager: { assets, upload: false },
          ...(value.project ? { projectData: value.project } : { components: value.html || '', style: value.css || BLOCK_CSS }),
          canvas: { styles: [] },
        });
        for (const b of BLOCKS) editor.BlockManager.add(b.id, { label: b.label, category: b.category, content: b.content });
        editor.on('update', () => setDirty(true));
        editorRef.current = editor;
        // Open the blocks panel so people see what they can drag in.
        editor.Commands.run('open-blocks');
        setLoading(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      editorRef.current?.destroy();
      editorRef.current = null;
    };
    // Load once per open.
  }, []);

  const save = () => {
    const editor = editorRef.current;
    if (!editor) return;
    onSave({
      id: value.id,
      html: editor.getHtml(),
      css: editor.getCss() ?? '',
      project: editor.getProjectData() as unknown as Record<string, unknown>,
    });
    setDirty(false);
  };

  const close = async () => {
    if (dirty && !(await confirmDialog({ title: 'Close without saving?', message: 'Your changes to this design are lost.', confirmText: 'Discard', danger: true }))) return;
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950" role="dialog" aria-modal="true" aria-label="Visual design editor">
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-slate-800">
        <div>
          <h2 className="text-sm font-bold text-slate-100">{title}</h2>
          <p className="text-[11px] text-slate-400">Drag blocks from the right, click any element to edit text, styles and images.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={save} disabled={loading || !!error} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-50" style={brandStyle(adminColor)}>
            <Save className="w-3.5 h-3.5" aria-hidden="true" /> Save design
          </button>
          <button type="button" onClick={() => void close()} className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800" aria-label="Close visual editor">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      {loading && (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading the visual editor…
        </div>
      )}
      {error && <p className="m-4 text-sm text-red-400" role="alert">The visual editor could not start: {error}</p>}
      <div ref={holderRef} className="flex-1 min-h-0 bg-white" />
    </div>
  );
}
