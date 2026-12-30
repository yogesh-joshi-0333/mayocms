import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import {
  buildScreenItems,
  createLatestGate,
  flattenGroups,
  isPaletteShortcut,
  matchScreenItems,
  mergeGroups,
  moveActiveIndex,
  paletteRowKey,
  type PaletteGroup,
  type PaletteItem,
  type ScreenSources,
} from '../command-palette';

/**
 * The admin command palette: Ctrl/Cmd+K (or the search button in the top bar) opens a
 * combobox over Screens (built here from the menu this user already sees), Content, Users
 * and Media (searched on the server, which filters each group by permission). Fully keyboard
 * operable: arrows move, Enter opens, Escape closes, Tab stays inside. Search replies are
 * newest-answer-wins, so a slow earlier answer never replaces a newer one.
 */

const LISTBOX_ID = 'mayo-palette-listbox';

/** DOM id of one option row, for aria-activedescendant. */
export function paletteOptionId(rowKey: string): string {
  return `mayo-palette-option-${rowKey.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: ScreenSources['user'];
  navItems: ScreenSources['navItems'];
  postTypes: ScreenSources['postTypes'];
  models: ScreenSources['models'];
  pluginMenus: ScreenSources['pluginMenus'];
  onNavigate: (path: string) => void;
}

export function CommandPalette({ open, onOpenChange, user, navItems, postTypes, models, pluginMenus, onNavigate }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [serverGroups, setServerGroups] = useState<PaletteGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const gateRef = useRef(createLatestGate());
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const screens = useMemo(
    () => buildScreenItems({ user, navItems, postTypes, models, pluginMenus }),
    [user, navItems, postTypes, models, pluginMenus]
  );
  const groups = useMemo(() => mergeGroups(matchScreenItems(screens, query), serverGroups), [screens, query, serverGroups]);
  const flat = useMemo(() => flattenGroups(groups), [groups]);
  const activeIndex = flat.findIndex((row) => paletteRowKey(row.groupId, row.item.id) === activeKey);
  const effectiveActiveKey = activeIndex >= 0 ? activeKey : flat[0] ? paletteRowKey(flat[0].groupId, flat[0].item.id) : null;

  // Ctrl/Cmd+K toggles the palette from anywhere in the admin, except inside the editor
  // (where Ctrl+K adds a link) and while another dialog is open.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      if (open) {
        event.preventDefault();
        onOpenChange(false);
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('.ProseMirror, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      onOpenChange(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  // Opening starts fresh, focuses the search box and locks page scroll; closing gives the
  // focus back to where it was and drops any search still in flight.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setServerGroups([]);
    setLoading(false);
    setError(null);
    setActiveKey(null);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      gateRef.current.invalidate();
      abortRef.current?.abort();
      previousFocus?.focus();
    };
  }, [open]);

  // Keep the active row in view while arrowing through a long list.
  useEffect(() => {
    if (open && effectiveActiveKey) document.getElementById(paletteOptionId(effectiveActiveKey))?.scrollIntoView({ block: 'nearest' });
  }, [open, effectiveActiveKey]);

  // Server search, debounced. A new word invalidates and aborts the previous search at once,
  // so only the newest answer can ever be shown.
  useEffect(() => {
    if (!open) return;
    gateRef.current.invalidate();
    abortRef.current?.abort();
    const word = query.trim();
    if (!word) {
      setServerGroups([]);
      setLoading(false);
      setError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      const token = gateRef.current.begin();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      void (async () => {
        try {
          const res = await fetch(`/api/v1/search/admin?q=${encodeURIComponent(word)}`, { signal: controller.signal });
          const json = (await res.json().catch(() => null)) as { success?: boolean; data?: { groups?: PaletteGroup[] } } | null;
          if (!gateRef.current.isCurrent(token)) return;
          if (!res.ok || !json?.success) throw new Error('search failed');
          setServerGroups(json.data?.groups ?? []);
          setError(null);
        } catch {
          if (!gateRef.current.isCurrent(token) || controller.signal.aborted) return;
          setServerGroups([]);
          setError('Search failed. Try again.');
        } finally {
          if (gateRef.current.isCurrent(token)) setLoading(false);
        }
      })();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, query]);

  if (!open) return null;

  const select = (item: PaletteItem) => {
    onOpenChange(false);
    onNavigate(item.path);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (event.key === 'Enter') {
      const row = flat[activeIndex >= 0 ? activeIndex : 0];
      if (row) {
        event.preventDefault();
        select(row.item);
      }
      return;
    }
    const next = moveActiveIndex(activeIndex, flat.length, event.key);
    if (next !== activeIndex && next >= 0) {
      event.preventDefault();
      const row = flat[next]!;
      setActiveKey(paletteRowKey(row.groupId, row.item.id));
    }
  };

  return (
    <CommandPaletteView
      query={query}
      groups={groups}
      activeId={effectiveActiveKey}
      loading={loading}
      error={error}
      inputRef={inputRef}
      onQueryChange={(value) => {
        setQuery(value);
        setActiveKey(null);
      }}
      onSelect={select}
      onClose={() => onOpenChange(false)}
      onActiveChange={setActiveKey}
      onKeyDown={onKeyDown}
    />
  );
}

export interface CommandPaletteViewProps {
  query: string;
  groups: PaletteGroup[];
  /** Row key (`group:item`) of the active option, or null when there are no results. */
  activeId: string | null;
  loading: boolean;
  error: string | null;
  inputRef?: RefObject<HTMLInputElement>;
  onQueryChange: (value: string) => void;
  onSelect: (item: PaletteItem) => void;
  onClose: () => void;
  onActiveChange: (rowKey: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/** Exported for tests; the admin renders it through <CommandPalette />. */
export function CommandPaletteView({ query, groups, activeId, loading, error, inputRef, onQueryChange, onSelect, onClose, onActiveChange, onKeyDown }: CommandPaletteViewProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const count = groups.reduce((total, group) => total + group.items.length, 0);

  // Tab cycles between the search box and the close button instead of leaving the dialog.
  const trapTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const controls = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('input, button')).filter(
      (el) => !(el as HTMLButtonElement).disabled
    );
    if (controls.length === 0) return;
    const current = controls.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (current <= 0 ? controls.length - 1 : current - 1) : (current + 1) % controls.length;
    event.preventDefault();
    controls[next]?.focus();
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-black/60 backdrop-blur-sm p-4 pt-[10dvh]"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={trapTab}
        className="w-full max-w-xl overflow-hidden rounded-3xl border border-slate-700 glass-strong shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-slate-700/60 px-4">
          <Search className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search screens, content, users and media"
            aria-expanded={groups.length > 0}
            aria-controls={groups.length > 0 ? LISTBOX_ID : undefined}
            aria-activedescendant={activeId && groups.length > 0 ? paletteOptionId(activeId) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Search screens, content, users, media…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={onKeyDown}
            className="w-full bg-transparent py-4 text-base text-slate-50 outline-none placeholder:text-slate-500"
          />
          {loading && <Loader2 className="h-5 w-5 shrink-0 animate-spin text-slate-400" aria-hidden="true" />}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="shrink-0 rounded-full p-1.5 text-slate-300 hover:bg-white/10 hover:text-slate-50"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <p className="sr-only" role="status" aria-live="polite">
          {loading ? 'Searching…' : `${count} ${count === 1 ? 'result' : 'results'}`}
        </p>
        {error && (
          <p role="alert" className="px-4 py-3 text-sm text-red-300">
            {error}
          </p>
        )}

        {groups.length > 0 ? (
          <ul role="listbox" id={LISTBOX_ID} aria-label="Search results" className="max-h-[50dvh] overflow-y-auto p-2">
            {groups.map((group) => {
              const labelId = `mayo-palette-group-${group.id}`;
              return (
                <li key={group.id} role="presentation">
                  <div role="group" aria-labelledby={labelId}>
                    <p id={labelId} className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                      {group.label}
                    </p>
                    <ul>
                      {group.items.map((item) => {
                        const rowKey = paletteRowKey(group.id, item.id);
                        const active = rowKey === activeId;
                        return (
                          <li
                            key={rowKey}
                            role="option"
                            id={paletteOptionId(rowKey)}
                            aria-selected={active}
                            onMouseEnter={() => onActiveChange(rowKey)}
                            onClick={() => onSelect(item)}
                            className={`cursor-pointer rounded-xl px-3 py-2 ${active ? 'bg-white/10 text-slate-50' : 'text-slate-200'}`}
                          >
                            <span className="block truncate text-sm font-medium">{item.title}</span>
                            {item.subtitle && <span className="block truncate text-xs text-slate-400">{item.subtitle}</span>}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          !error && (
            <p className="px-4 py-8 text-center text-sm text-slate-400">
              {loading ? 'Searching…' : query.trim() ? `No results for “${query.trim()}”.` : 'Type to search screens, content, users and media.'}
            </p>
          )
        )}

        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-700/60 px-4 py-2.5 text-xs text-slate-400">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Move
          </span>
          <span>
            <kbd>Enter</kbd> Open
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
}
