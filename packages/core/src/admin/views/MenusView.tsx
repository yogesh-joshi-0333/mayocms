import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useState } from 'react';
import { Loader2, Menu as MenuIcon, Plus, Save, Trash2 } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface NavLinkItem {
  id: string;
  label: string;
  url: string;
}

interface MenuRecord {
  id: string;
  name: string;
  location: 'header' | 'footer' | 'none';
  items: NavLinkItem[];
}

interface MenusViewProps {
  settings: SiteBrandingSettings;
}

export function MenusView({ settings }: MenusViewProps) {
  const [menus, setMenus] = useState<MenuRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');

  const loadMenus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/menus');
      const json = (await res.json()) as { success: boolean; data?: { items: MenuRecord[] } };
      if (res.ok && json.success && json.data) {
        setMenus(json.data.items);
        if (!selectedId && json.data.items[0]) {
          setSelectedId(json.data.items[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    void loadMenus();
  }, [loadMenus]);

  const activeMenu = menus.find((m) => m.id === selectedId) ?? menus[0] ?? null;

  const updateActiveMenu = (patch: Partial<MenuRecord>) => {
    if (!activeMenu) return;
    setMenus((prev) => prev.map((m) => (m.id === activeMenu.id ? { ...m, ...patch } : m)));
  };

  const handleAddLink = () => {
    if (!activeMenu || !newLabel.trim() || !newUrl.trim()) return;
    updateActiveMenu({
      items: [
        ...activeMenu.items,
        { id: `nav-${Date.now()}`, label: newLabel.trim(), url: newUrl.trim() },
      ],
    });
    setNewLabel('');
    setNewUrl('');
  };

  const handleSave = async () => {
    if (!activeMenu) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/menus/${activeMenu.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: activeMenu.name,
          location: activeMenu.location,
          items: activeMenu.items,
        }),
      });
      if (res.ok) {
        setNotice('Menu saved and live navigation updated.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <MenuIcon className="w-6 h-6 text-blue-400" /> Navigation Menus
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Manage Header & Footer navigation links rendered on your public Astro site.
        </p>
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
          {notice}
        </div>
      )}

      {loading ? (
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
      ) : activeMenu ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="menus-menu-name" className="block text-xs font-medium text-slate-300 mb-1">Menu Name</label>
              <input id="menus-menu-name"
                type="text"
                value={activeMenu.name}
                onChange={(e) => updateActiveMenu({ name: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
            </div>
            <div>
              <label htmlFor="menus-display-location" className="block text-xs font-medium text-slate-300 mb-1">
                Display Location
              </label>
              <select id="menus-display-location"
                value={activeMenu.location}
                onChange={(e) =>
                  updateActiveMenu({ location: e.target.value as MenuRecord['location'] })
                }
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              >
                <option value="header">Primary Header</option>
                <option value="footer">Footer</option>
                <option value="none">Unassigned</option>
              </select>
            </div>
          </div>

          <div className="space-y-2 border-t border-slate-800 pt-4">
            <h2 className="text-xs font-semibold uppercase text-slate-400">Menu Items</h2>
            {activeMenu.items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-800 bg-slate-950/60"
              >
                <div>
                  <p className="text-sm font-medium text-slate-100">{item.label}</p>
                  <p className="text-xs font-mono text-slate-400">{item.url}</p>
                </div>
                <button aria-label={`Remove "${item.label}" from the menu`}
                  type="button"
                  onClick={() =>
                    updateActiveMenu({
                      items: activeMenu.items.filter((i) => i.id !== item.id),
                    })
                  }
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            ))}

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2">
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Link Label (e.g., Portfolio)"
                aria-label="Link label"
                className="sm:col-span-5 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
              />
              <input
                type="text"
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder="URL (e.g., /portfolio)"
                aria-label="Link URL"
                className="sm:col-span-5 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 font-mono text-sm"
              />
              <button
                type="button"
                onClick={handleAddLink}
                className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white"
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
              style={brandStyle(settings.primaryColor)}
            >
              <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save Menu'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
