import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { fetchAllItems } from '../fetch-all';
import { dropBefore, moveItem, setParent, treeOrder } from '../../shared/menu-tree';
import { useCallback, useEffect, useState } from 'react';
import { useUnsavedGuard } from '../editor/unsaved-guard';
import { ArrowDown, ArrowUp, Copy, GripVertical, Loader2, Menu as MenuIcon, Plus, Save, Trash2 } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BusyButton } from '../components/BusyButton';
import { typedLink } from '../../shared/typed-link';

type LinkType = 'custom' | 'page' | 'post';

interface NavLinkItem {
  id: string;
  label: string;
  type?: LinkType;
  url: string;
  refId?: string;
  parentId?: string | null;
}

interface MenuRecord {
  id: string;
  name: string;
  location: 'header' | 'footer' | 'none';
  items: NavLinkItem[];
  description?: string;
  autoAdd?: boolean;
}

interface ContentOption {
  id: string;
  title: string;
}

interface MenusViewProps {
  settings: SiteBrandingSettings;
}

const field = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
const iconBtn = 'p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent';

const loadPublished = (type: 'page' | 'post') => fetchAllItems<ContentOption>(`/api/v1/content/${type}?summary=1`).catch(() => []);

export function MenusView({ settings }: MenusViewProps) {
  const [menus, setMenus] = useState<MenuRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [content, setContent] = useState<Record<'page' | 'post', ContentOption[]>>({ page: [], post: [] });
  const [dragId, setDragId] = useState<string | null>(null);

  const [newType, setNewType] = useState<LinkType>('custom');
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newRef, setNewRef] = useState('');

  // Leaving with edits that were not saved asks first (QA U8); a fresh load from the server is the new saved state.
  const guard = useUnsavedGuard(JSON.stringify(menus), !loading);

  const loadMenus = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/v1/menus');
      const json = (await res.json()) as { success: boolean; data?: { items: MenuRecord[] } };
      if (res.ok && json.success && json.data) {
        guard.forget();
        setMenus(json.data.items.map((m) => ({ ...m, items: treeOrder(m.items) })));
        setSelectedId((cur) => cur || json.data!.items[0]?.id || '');
      } else {
        setLoadError('Could not load the menus.');
      }
    } catch (err) {
      setLoadError(plainErrorMessage(err, 'Could not load the menus.'));
    } finally {
      setLoading(false);
    }
  }, [guard]);

  useEffect(() => {
    void loadMenus();
    void Promise.all([loadPublished('page'), loadPublished('post')]).then(([page, post]) => setContent({ page, post }));
  }, [loadMenus]);

  const activeMenu = menus.find((m) => m.id === selectedId) ?? menus[0] ?? null;
  const items = activeMenu?.items ?? [];

  const updateActiveMenu = (patch: Partial<MenuRecord>) => {
    if (!activeMenu) return;
    setMenus((prev) => prev.map((m) => (m.id === activeMenu.id ? { ...m, ...patch } : m)));
  };
  const setItems = (next: NavLinkItem[]) => updateActiveMenu({ items: next });
  const patchItem = (id: string, patch: Partial<NavLinkItem>) =>
    setItems(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  const targetText = (item: NavLinkItem) => {
    if (item.type === 'page' || item.type === 'post') {
      const found = content[item.type].find((c) => c.id === item.refId);
      return `${item.type === 'page' ? 'Page' : 'Post'}: ${found?.title ?? 'not published / deleted'}`;
    }
    return item.url;
  };

  const canAdd = newLabel.trim() && (newType === 'custom' ? newUrl.trim() : newRef);
  const handleAddLink = () => {
    if (!activeMenu || !canAdd) return;
    setItems([
      ...items,
      newType === 'custom'
        ? { id: `nav-${Date.now()}`, label: newLabel.trim(), type: 'custom', url: typedLink(newUrl), parentId: null }
        : { id: `nav-${Date.now()}`, label: newLabel.trim(), type: newType, url: '', refId: newRef, parentId: null },
    ]);
    setNewLabel('');
    setNewUrl('');
    setNewRef('');
  };

  const pickContent = (id: string) => {
    setNewRef(id);
    // Pre-fill the label with the title; the user can still change it.
    const title = newType !== 'custom' ? content[newType].find((c) => c.id === id)?.title : undefined;
    if (title && !newLabel.trim()) setNewLabel(title);
  };

  const handleCreateMenu = async () => {
    try {
    const res = await fetch('/api/v1/menus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Menu ${menus.length + 1}`, location: 'none', items: [] }),
    });
    const json = (await res.json().catch(() => null)) as { data?: { id: string }; error?: { message?: string } } | null;
    if (res.ok && json?.data) {
      setSelectedId(json.data.id);
      await loadMenus();
    } else {
      setNotice({ ok: false, text: json?.error?.message ?? 'Could not create the menu.' });
    }
    } catch (err) {
      setNotice({ ok: false, text: plainErrorMessage(err, 'Could not create the menu.') });
    }
  };

  const handleDuplicateMenu = async () => {
    if (!activeMenu) return;
    const res = await fetch(`/api/v1/menus/${activeMenu.id}/duplicate`, { method: 'POST' });
    const json = (await res.json().catch(() => null)) as { data?: { id: string; name: string }; error?: { message?: string } } | null;
    if (res.ok && json?.data) {
      setSelectedId(json.data.id);
      await loadMenus();
      setNotice({ ok: true, text: `Duplicated as "${json.data.name}" (not assigned to a location).` });
    } else {
      setNotice({ ok: false, text: json?.error?.message ?? 'Could not duplicate the menu.' });
    }
  };

  const handleSave = async () => {
    if (!activeMenu) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/menus/${activeMenu.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: activeMenu.name, location: activeMenu.location, items, description: activeMenu.description ?? '', autoAdd: activeMenu.autoAdd ?? false }),
      });
      if (res.ok) guard.markSaved();
      setNotice(
        res.ok
          ? { ok: true, text: 'Menu saved and live navigation updated.' }
          : { ok: false, text: await failureMessage(res, 'Could not save: check every item has a label and a URL or selected page/post.') }
      );
    } catch (err) {
      setNotice({ ok: false, text: plainErrorMessage(err, 'Could not save the menu. Your changes are still on this screen.') });
    } finally {
      setSaving(false);
    }
  };

  const topLevel = items.filter((i) => !i.parentId);

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <MenuIcon className="w-6 h-6 text-blue-400" aria-hidden="true" /> Navigation Menus
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Build header and footer menus. Drag items (or use the arrows) to reorder; choose a parent to make a submenu.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {menus.length > 1 && (
            <select aria-label="Menu to edit" value={activeMenu?.id ?? ''} onChange={(e) => setSelectedId(e.target.value)} className={field}>
              {menus.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          )}
          {activeMenu && (
            <BusyButton type="button" onClick={() => handleDuplicateMenu()} className="inline-flex items-center gap-1 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 whitespace-nowrap">
              <Copy className="w-3.5 h-3.5" aria-hidden="true" /> Duplicate
            </BusyButton>
          )}
          <BusyButton type="button" onClick={() => handleCreateMenu()} className="inline-flex items-center gap-1 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 whitespace-nowrap">
            <Plus className="w-3.5 h-3.5" aria-hidden="true" /> New menu
          </BusyButton>
        </div>
      </div>

      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`p-3.5 rounded border text-sm ${notice.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {notice.text}
        </div>
      )}

      {loading ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      ) : activeMenu ? (
        <div className="rounded-3xl glass p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="menus-menu-name" className="block text-xs font-medium text-slate-300 mb-1">Menu Name</label>
              <input id="menus-menu-name" type="text" value={activeMenu.name} onChange={(e) => updateActiveMenu({ name: e.target.value })} className={field} />
            </div>
            <div>
              <label htmlFor="menus-menu-description" className="block text-xs font-medium text-slate-300 mb-1">Description</label>
              <input id="menus-menu-description" type="text" maxLength={500} value={activeMenu.description ?? ''} onChange={(e) => updateActiveMenu({ description: e.target.value })} placeholder="What this menu is for (not shown on the site)" className={field} />
            </div>
            <div>
              <label htmlFor="menus-display-location" className="block text-xs font-medium text-slate-300 mb-1">Display Location</label>
              <select id="menus-display-location" value={activeMenu.location} onChange={(e) => updateActiveMenu({ location: e.target.value as MenuRecord['location'] })} className={field}>
                <option value="header">Primary Header</option>
                <option value="footer">Footer</option>
                <option value="none">Unassigned</option>
              </select>
            </div>
          </div>

          <label className="flex items-start gap-2 text-sm text-slate-300">
            <input type="checkbox" checked={activeMenu.autoAdd ?? false} onChange={(e) => updateActiveMenu({ autoAdd: e.target.checked })} className="mt-0.5" />
            <span>Automatically add new top-level pages to this menu when they are published.</span>
          </label>

          <div className="space-y-2 border-t border-slate-800 pt-4">
            <h2 className="text-xs font-semibold text-slate-400">Menu Items</h2>
            {items.length === 0 && <p className="text-sm text-slate-400">No items yet. Add one below.</p>}
            <ul className="space-y-2">
              {items.map((item) => {
                const siblings = items.filter((i) => (i.parentId ?? null) === (item.parentId ?? null));
                const pos = siblings.indexOf(item);
                const hasChildren = items.some((i) => i.parentId === item.id);
                return (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      setDragId(item.id);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => setDragId(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragId) setItems(dropBefore(items, dragId, item.id));
                      setDragId(null);
                    }}
                    className={`flex flex-wrap items-center gap-2 p-3 rounded-md border bg-slate-950/60 ${item.parentId ? 'ml-8 border-slate-800/70' : 'border-slate-800'} ${dragId === item.id ? 'opacity-50' : ''}`}
                  >
                    <GripVertical className="w-4 h-4 text-slate-500 cursor-grab shrink-0" aria-hidden="true" />
                    <div className="flex-1 min-w-[10rem]">
                      <input
                        type="text"
                        value={item.label}
                        aria-label="Menu item label"
                        onChange={(e) => patchItem(item.id, { label: e.target.value })}
                        className="w-full px-2 py-1 mb-1 rounded bg-slate-950 border border-slate-700 text-sm font-medium text-slate-100"
                      />
                      <p className="text-xs font-mono text-slate-400 truncate">{targetText(item)}</p>
                    </div>
                    <select
                      aria-label={`Parent of "${item.label}"`}
                      value={item.parentId ?? ''}
                      disabled={hasChildren}
                      title={hasChildren ? 'This item has submenu items, so it stays top-level.' : undefined}
                      onChange={(e) => setItems(setParent(items, item.id, e.target.value || null))}
                      className="px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-200 text-xs disabled:opacity-50"
                    >
                      <option value="">Top level</option>
                      {topLevel
                        .filter((t) => t.id !== item.id)
                        .map((t) => (
                          <option key={t.id} value={t.id}>Under: {t.label}</option>
                        ))}
                    </select>
                    <button type="button" aria-label={`Move "${item.label}" up`} disabled={pos <= 0} onClick={() => setItems(moveItem(items, item.id, -1))} className={iconBtn}>
                      <ArrowUp className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`Move "${item.label}" down`} disabled={pos === siblings.length - 1} onClick={() => setItems(moveItem(items, item.id, 1))} className={iconBtn}>
                      <ArrowDown className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove "${item.label}" from the menu`}
                      // Removing a parent lifts its submenu items to the top level instead of deleting them.
                      onClick={() => setItems(treeOrder(items.filter((i) => i.id !== item.id).map((i) => (i.parentId === item.id ? { ...i, parentId: null } : i))))}
                      className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>

            <fieldset className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-3">
              <legend className="text-xs font-semibold text-slate-400 mb-2">Add item</legend>
              <select
                aria-label="Link type"
                value={newType}
                onChange={(e) => {
                  setNewType(e.target.value as LinkType);
                  setNewRef('');
                }}
                className={`sm:col-span-2 ${field}`}
              >
                <option value="custom">Custom URL</option>
                <option value="page">Page</option>
                <option value="post">Post</option>
              </select>
              {newType === 'custom' ? (
                <input type="text" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="URL (e.g., /portfolio or https://…)" aria-label="Link URL" className={`sm:col-span-4 font-mono ${field}`} />
              ) : (
                <select aria-label={`Choose a ${newType}`} value={newRef} onChange={(e) => pickContent(e.target.value)} className={`sm:col-span-4 ${field}`}>
                  <option value="">{content[newType].length ? `Choose a published ${newType}…` : `No published ${newType}s yet`}</option>
                  {content[newType].map((c) => (
                    <option key={c.id} value={c.id}>{c.title}</option>
                  ))}
                </select>
              )}
              <input type="text" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="Label (e.g., Portfolio)" aria-label="Link label" className={`sm:col-span-4 ${field}`} />
              <button type="button" disabled={!canAdd} onClick={handleAddLink} className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 disabled:opacity-50">
                <Plus className="w-3.5 h-3.5" aria-hidden="true" /> Add
              </button>
            </fieldset>
          </div>

          <div className="flex justify-end pt-2">
            <button type="button" disabled={saving} onClick={() => void handleSave()} className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
              <Save className="w-4 h-4" aria-hidden="true" /> {saving ? 'Saving...' : 'Save Menu'}
            </button>
          </div>
        </div>
      ) : loadError ? (
        <LoadErrorState what="menus" detail={loadError} onRetry={() => void loadMenus()} />
      ) : (
        <EmptyState title="No menus yet." purpose="A menu is a list of links shown in your theme. Use “New menu” to create the first one." />
      )}
    </div>
  );
}
