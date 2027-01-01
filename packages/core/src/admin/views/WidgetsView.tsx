import { NumberInput } from '../components/NumberInput';
import { brandStyle } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { ArrowDown, ArrowUp, Loader2, Pencil, Plus, Save, Trash2, LayoutTemplate } from 'lucide-react';
import { confirmDialog, promptDialog } from '../components/Dialog';
import type { SiteBrandingSettings } from '../types';

type WidgetType = 'text' | 'search' | 'recent-posts' | 'categories' | 'links';
interface Widget {
  type: WidgetType;
  title: string;
  text?: string;
  count?: number;
  links?: Array<{ label: string; url: string }>;
}
type Areas = Record<'sidebar' | 'footer', Widget[]>;

const TYPE_LABELS: Record<WidgetType, string> = {
  text: 'Text',
  search: 'Search box',
  'recent-posts': 'Recent posts',
  categories: 'Categories',
  links: 'Links',
};
interface EditorPattern {
  id: string;
  name: string;
  blocks: unknown[];
}

const field = 'mt-1 w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const iconBtn = 'p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30';

/**
 * Saved reusable patterns (task 69): writers save/insert them in the editor, but
 * renaming or deleting one had no screen at all — at the 50-pattern cap the
 * editor said "delete one first" with nowhere to do it. Hidden when this user
 * may not read patterns (the API answers 403).
 */
function PatternsSection() {
  const [patterns, setPatterns] = useState<EditorPattern[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/editor-patterns');
      const json = (await res.json().catch(() => null)) as { data?: { items?: EditorPattern[] } } | null;
      if (res.ok && Array.isArray(json?.data?.items)) setPatterns(json.data.items);
    } catch {
      // No section rather than a broken one; the editor still lists patterns.
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (patterns === null) return null;

  const rename = async (pattern: EditorPattern) => {
    const name = await promptDialog({
      title: 'Rename pattern',
      label: 'Pattern name',
      defaultValue: pattern.name,
      confirmText: 'Rename',
      validate: (value) => (value.trim() && value.trim().length <= 80 ? null : 'Give the pattern a name of at most 80 characters.'),
    });
    if (!name || name.trim() === pattern.name) return;
    try {
      const res = await fetch(`/api/v1/editor-patterns/${encodeURIComponent(pattern.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (res.ok) {
        setNote(null);
        await load();
      } else setNote(json?.error?.message ?? 'The pattern could not be renamed.');
    } catch {
      setNote('The pattern could not be renamed. Check your connection and try again.');
    }
  };

  const remove = async (pattern: EditorPattern) => {
    const sure = await confirmDialog({
      title: `Delete the pattern "${pattern.name}"?`,
      message: 'Posts that already inserted it keep their copy. It can no longer be inserted into new posts.',
      confirmText: 'Delete pattern',
      danger: true,
    });
    if (!sure) return;
    try {
      const res = await fetch(`/api/v1/editor-patterns/${encodeURIComponent(pattern.id)}`, { method: 'DELETE' });
      if (res.ok) {
        setNote(null);
        await load();
      } else setNote('The pattern could not be deleted.');
    } catch {
      setNote('The pattern could not be deleted. Check your connection and try again.');
    }
  };

  return (
    <section aria-label="Reusable patterns" className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
      <h2 className="text-slate-100 font-semibold">Reusable patterns</h2>
      <p className="text-sm text-slate-400">
        Block lists saved from the editor ("Save this post as a pattern") that writers insert into other posts.
        At most 50 can be saved; rename or delete them here.
      </p>
      {note && <p role="alert" className="text-red-300 text-sm">{note}</p>}
      {patterns.length === 0 && <p className="text-sm text-slate-400">No patterns saved yet.</p>}
      {patterns.map((pattern) => (
        <div key={pattern.id} className="flex items-center gap-2 rounded-lg border border-slate-800 p-3">
          <span className="text-sm text-slate-100">{pattern.name}</span>
          <span className="text-xs text-slate-400">{pattern.blocks.length} block{pattern.blocks.length === 1 ? '' : 's'}</span>
          <span className="flex-1" />
          <button type="button" aria-label={`Rename pattern ${pattern.name}`} onClick={() => void rename(pattern)} className={iconBtn}><Pencil className="w-4 h-4" aria-hidden="true" /></button>
          <button type="button" aria-label={`Delete pattern ${pattern.name}`} onClick={() => void remove(pattern)} className={iconBtn}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>
        </div>
      ))}
    </section>
  );
}

export function WidgetsView({ settings }: { settings: SiteBrandingSettings }) {
  const [areas, setAreas] = useState<Areas>({ sidebar: [], footer: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const guard = useUnsavedGuard(JSON.stringify(areas), !loading);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/widgets');
      const json = (await res.json().catch(() => null)) as { data?: { areas: Areas } } | null;
      if (res.ok && json?.data?.areas) {
        guard.forget();
        setAreas(json.data.areas);
      } else setNotice({ ok: false, text: 'Could not load the widgets.' });
    } catch {
      setNotice({ ok: false, text: 'Could not load the widgets. Check your connection and try again.' });
    } finally {
      setLoading(false);
    }
  }, [guard]);

  useEffect(() => { void load(); }, [load]);

  const update = (area: keyof Areas, index: number, patch: Partial<Widget>) =>
    setAreas((cur) => ({ ...cur, [area]: cur[area].map((w, i) => (i === index ? { ...w, ...patch } : w)) }));

  const move = (area: keyof Areas, index: number, delta: number) =>
    setAreas((cur) => {
      const list = [...cur[area]];
      const to = index + delta;
      if (to < 0 || to >= list.length) return cur;
      [list[index], list[to]] = [list[to]!, list[index]!];
      return { ...cur, [area]: list };
    });

  const add = (area: keyof Areas, type: WidgetType) => {
    const widget: Widget = { type, title: TYPE_LABELS[type], ...(type === 'text' ? { text: '' } : {}), ...(type === 'recent-posts' ? { count: 5 } : {}), ...(type === 'links' ? { links: [{ label: '', url: '' }] } : {}) };
    setAreas((cur) => ({ ...cur, [area]: [...cur[area], widget] }));
  };

  const save = async () => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/widgets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ areas }),
      });
      const json = (await res.json().catch(() => null)) as { data?: { areas: Areas }; error?: { message?: string } } | null;
      if (res.ok && json?.data?.areas) {
        guard.forget();
        setAreas(json.data.areas);
        setNotice({ ok: true, text: 'Widgets saved. Themes show them in the sidebar and footer areas.' });
      } else {
        setNotice({ ok: false, text: json?.error?.message ?? 'Could not save the widgets.' });
      }
    } catch {
      setNotice({ ok: false, text: 'Could not save the widgets. Check your connection and try again.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="flex items-center gap-2 text-slate-300"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Loading widgets…</p>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <LayoutTemplate className="w-6 h-6 text-blue-400" aria-hidden="true" /> Widgets
          </h1>
          <p className="text-sm text-slate-400 mt-1">
          Small blocks for the sidebar and footer. Text is shown as plain text (no HTML), so widgets cannot break the site design.
          </p>
        </div>
        <button type="button" onClick={() => void save()} disabled={saving} style={brandStyle(settings.adminColor)} className="inline-flex items-center gap-2 px-4 py-2 rounded text-white text-sm disabled:opacity-50">
          <Save className="w-4 h-4" aria-hidden="true" /> {saving ? 'Saving…' : 'Save widgets'}
        </button>
      </div>
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-emerald-300 text-sm' : 'text-red-300 text-sm'}>{notice.text}</p>}
      {(Object.keys(areas) as Array<keyof Areas>).map((area) => (
        <section key={area} aria-label={`${area} widgets`} className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
          <h2 className="text-slate-100 font-semibold capitalize">{area}</h2>
          {areas[area].length === 0 && <p className="text-sm text-slate-400">No widgets here yet.</p>}
          {areas[area].map((widget, index) => (
            <div key={index} className="rounded-lg border border-slate-800 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs uppercase tracking-wide text-slate-400">{TYPE_LABELS[widget.type]}</span>
                <span className="flex-1" />
                <button type="button" aria-label={`Move ${TYPE_LABELS[widget.type]} widget up`} disabled={index === 0} onClick={() => move(area, index, -1)} className={iconBtn}><ArrowUp className="w-4 h-4" aria-hidden="true" /></button>
                <button type="button" aria-label={`Move ${TYPE_LABELS[widget.type]} widget down`} disabled={index === areas[area].length - 1} onClick={() => move(area, index, 1)} className={iconBtn}><ArrowDown className="w-4 h-4" aria-hidden="true" /></button>
                <button type="button" aria-label={`Remove ${TYPE_LABELS[widget.type]} widget`} onClick={() => setAreas((cur) => ({ ...cur, [area]: cur[area].filter((_, i) => i !== index) }))} className={iconBtn}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>
              </div>
              <label className="block text-xs text-slate-400">Title
                <input className={field} value={widget.title} maxLength={120} onChange={(e) => update(area, index, { title: e.target.value })} />
              </label>
              {widget.type === 'text' && (
                <label className="block text-xs text-slate-400">Text
                  <textarea className={field} rows={4} maxLength={5000} value={widget.text ?? ''} onChange={(e) => update(area, index, { text: e.target.value })} />
                </label>
              )}
              {widget.type === 'recent-posts' && (
                <label className="block text-xs text-slate-400">How many posts (1–20)
                  <NumberInput className={field} min={1} max={20} value={widget.count ?? 5} onChange={(n) => update(area, index, { count: n })} />
                </label>
              )}
              {widget.type === 'links' && (
                <div className="space-y-2">
                  {(widget.links ?? []).map((link, li) => (
                    <div key={li} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                      <label className="text-xs text-slate-400">Link text
                        <input className={field} value={link.label} maxLength={120} onChange={(e) => update(area, index, { links: (widget.links ?? []).map((l, i) => (i === li ? { ...l, label: e.target.value } : l)) })} />
                      </label>
                      <label className="text-xs text-slate-400">Link address
                        <input className={field} value={link.url} placeholder="https://… or /page" onChange={(e) => update(area, index, { links: (widget.links ?? []).map((l, i) => (i === li ? { ...l, url: e.target.value } : l)) })} />
                      </label>
                      <button type="button" aria-label={`Remove link ${li + 1}`} disabled={(widget.links ?? []).length <= 1} onClick={() => update(area, index, { links: (widget.links ?? []).filter((_, i) => i !== li) })} className={iconBtn}><Trash2 className="w-4 h-4" aria-hidden="true" /></button>
                    </div>
                  ))}
                  <button type="button" disabled={(widget.links ?? []).length >= 50} className="text-sm text-blue-300 inline-flex items-center gap-1 disabled:opacity-40" onClick={() => update(area, index, { links: [...(widget.links ?? []), { label: '', url: '' }] })}>
                    <Plus className="w-4 h-4" aria-hidden="true" /> Add link
                  </button>
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {(Object.keys(TYPE_LABELS) as WidgetType[]).map((type) => (
              <button key={type} type="button" disabled={areas[area].length >= 20} onClick={() => add(area, type)} className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-700 text-slate-200 text-sm disabled:opacity-40">
                <Plus className="w-4 h-4" aria-hidden="true" /> {TYPE_LABELS[type]}
              </button>
            ))}
          </div>
        </section>
      ))}
      <PatternsSection />
    </div>
  );
}
