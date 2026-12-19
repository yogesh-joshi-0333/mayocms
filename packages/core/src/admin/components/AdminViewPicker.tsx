import { useEffect, useRef, useState } from 'react';
import { PanelsTopLeft, Check } from 'lucide-react';
import { ADMIN_VIEW_IDS, ADMIN_VIEWS, applyAdminView, getStoredAdminView, type AdminViewId } from '../admin-view';

/** Top bar button that changes how the admin looks (not what it does). The choice stays in this browser. */
export function AdminViewPicker() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<AdminViewId>(() => getStoredAdminView());
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const choose = (id: AdminViewId) => {
    setView(applyAdminView(id, { remember: true }));
  };

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="admin-view-picker"
        className="inline-flex items-center gap-2 px-3 py-2 rounded-full text-sm font-semibold text-slate-100 bg-slate-800"
      >
        <PanelsTopLeft className="w-4 h-4" aria-hidden="true" />
        <span className="hidden md:inline">Admin view</span>
        <span className="sr-only md:hidden">Admin view</span>
      </button>
      {open && (
        <div id="admin-view-picker" className="glass-strong rounded-3xl p-4 absolute right-0 mt-2 w-[22rem] max-w-[calc(100vw-2rem)] z-40">
          <p className="text-sm font-bold text-slate-100">Change admin view</p>
          <p className="text-xs text-slate-400 mt-0.5 mb-3">Only the look changes. Everything works the same. Saved in this browser.</p>
          <div role="radiogroup" aria-label="Admin view" className="grid gap-2">
            {ADMIN_VIEW_IDS.map((id) => {
              const info = ADMIN_VIEWS[id];
              const selected = id === view;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => choose(id)}
                  className={`flex items-center gap-3 text-left p-2.5 rounded-md border ${selected ? 'border-slate-100' : 'border-slate-700 hover:border-slate-500'} bg-white`}
                >
                  <span
                    aria-hidden="true"
                    className="shrink-0 w-16 h-11 rounded overflow-hidden flex border border-slate-700"
                    style={{ background: info.preview.canvas }}
                  >
                    <span className="w-4 h-full" style={{ background: info.preview.sidebar }} />
                    <span className="flex-1 p-1 flex flex-col gap-1">
                      <span className="h-1.5 rounded-sm w-3/4" style={{ background: info.preview.accent }} />
                      <span className="flex-1 rounded-sm" style={{ background: info.preview.card, boxShadow: '0 0 0 1px rgb(0 0 0 / 0.08)' }} />
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-100">{info.label}</span>
                    <span className="block text-xs text-slate-400">{info.description}</span>
                  </span>
                  {selected && <Check className="w-4 h-4 text-slate-100 shrink-0" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
