import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { DesignEditor, type DesignValue } from '../editor/DesignEditor';
import type { SiteBrandingSettings } from '../types';

/** Channel the page editor listens on, so it reloads after a design is saved in this tab. */
export const DESIGN_CHANNEL = 'mayo-visual-design';

interface Props {
  postType: string;
  postId: string;
  settings: SiteBrandingSettings;
}

type Block = Record<string, unknown> & { type?: string; attrs?: Record<string, unknown> };

function newDesignId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * /admin/visual/<type>/<id>: the visual editor on its own full-screen tab (opened from the page
 * editor's "Visual editor" button). Edits the page's first design block, or adds one at the end.
 */
export function VisualDesignPage({ postType, postId, settings }: Props) {
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [title, setTitle] = useState('');
  const [value, setValue] = useState<DesignValue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`/api/v1/content/${encodeURIComponent(postType)}/${encodeURIComponent(postId)}`);
        const json = (await res.json()) as { data?: { post: { title: string; contentBlocks?: Block[] } }; error?: { message: string } };
        if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not load the page.');
        const list = json.data.post.contentBlocks ?? [];
        setBlocks(list);
        setTitle(json.data.post.title);
        const existing = list.find((b) => b.type === 'design');
        const a = (existing?.attrs ?? {}) as Partial<DesignValue>;
        setValue(
          existing
            ? { id: a.id || newDesignId(), html: a.html ?? '', css: a.css ?? '', project: (a.project as DesignValue['project']) ?? null }
            : { id: newDesignId(), html: '', css: '', project: null }
        );
        document.title = `Visual editor: ${json.data.post.title}`;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [postType, postId]);

  const save = async (next: DesignValue) => {
    if (!blocks) return;
    setError(null);
    const block: Block = { type: 'design', attrs: { ...next } };
    const idx = blocks.findIndex((b) => b.type === 'design' && (b.attrs as { id?: string } | undefined)?.id === next.id);
    const first = blocks.findIndex((b) => b.type === 'design');
    const updated = [...blocks];
    if (idx >= 0) updated[idx] = block;
    else if (first >= 0) updated[first] = block;
    else updated.push(block);
    try {
      const res = await fetch(`/api/v1/content/${encodeURIComponent(postType)}/${encodeURIComponent(postId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentBlocks: updated }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not save the design.');
      setBlocks(updated);
      setValue(next);
      setSaved(`Saved at ${new Date().toLocaleTimeString()}. The page editor tab updates by itself.`);
      try {
        const channel = new BroadcastChannel(DESIGN_CHANNEL);
        channel.postMessage({ postType, postId });
        channel.close();
      } catch {
        // older browsers: the page editor shows the change after a reload
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const close = () => {
    window.close();
    // If the browser refuses (tab not opened by Mayo), go back to the page editor.
    window.location.href = `/admin/content/${postType}/edit/${postId}`;
  };

  if (error && !value) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-sm text-red-400" role="alert">
        {error}
      </div>
    );
  }
  if (!value) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-sm text-slate-400">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading…
      </div>
    );
  }
  return (
    <>
      <DesignEditor
        value={value}
        adminColor={settings.adminColor}
        title={`Visual editor: ${title}`}
        stayOpenOnSave
        onSave={(v) => void save(v)}
        onClose={close}
      />
      {(saved || error) && (
        <div
          role="status"
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] rounded-xl px-4 py-2 text-xs shadow-lg ${error ? 'bg-red-600 text-white' : 'bg-emerald-600 text-white'}`}
        >
          {error ?? saved}
        </div>
      )}
    </>
  );
}
