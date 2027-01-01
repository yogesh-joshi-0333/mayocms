import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { BusyButton } from './BusyButton';
import { adminDateTime } from '../admin-dates';

/**
 * The admin notification bell (tasks 79/80): unread count, the latest rows,
 * mark read / mark all read, and per-category preferences (in-app on/off,
 * email instant / daily digest / off). All data is the signed-in person's own.
 */

export interface NotificationItem {
  id: string;
  category: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreferenceItem {
  category: string;
  inApp: boolean;
  emailMode: 'instant' | 'digest' | 'off';
}

export const CATEGORY_LABELS: Record<string, string> = {
  system: 'System (backups, updates)',
  jobs: 'Background jobs',
  comments: 'Comments',
  updates: 'Updates',
};

export function unreadLabel(unread: number): string {
  if (unread <= 0) return 'Notifications, none unread';
  return `Notifications, ${unread} unread`;
}

/** Only a real admin path navigates inside the admin ('/administrator' does not). */
export function isAdminNotificationLink(link: string | null | undefined): boolean {
  return Boolean(link && /^\/admin(?:[/?#]|$)/.test(link));
}

export function NotificationBell({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [preferences, setPreferences] = useState<NotificationPreferenceItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(false);
  openRef.current = open;

  const load = useCallback(async () => {
    try {
      const [listRes, prefRes] = await Promise.all([
        fetch('/api/v1/notifications?perPage=20'),
        fetch('/api/v1/notifications/preferences'),
      ]);
      const list = (await listRes.json()) as { success: boolean; data?: { items: NotificationItem[]; total: number; unread: number } };
      const prefs = (await prefRes.json()) as { success: boolean; data?: { items: NotificationPreferenceItem[] } };
      if (list.success && list.data) {
        setItems(list.data.items);
        setTotal(list.data.total);
        setPage(1);
        setUnread(list.data.unread);
      }
      if (prefs.success && prefs.data) setPreferences(prefs.data.items);
      setError(list.success ? null : 'Notifications could not be loaded.');
    } catch {
      setError('Notifications could not be loaded.');
    }
  }, []);

  useEffect(() => {
    void load();
    // The unread badge must not go stale while the admin stays open: refresh
    // once a minute, only while the tab is visible and the panel is closed
    // (an open panel keeps the list the person is reading; reopening reloads).
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !openRef.current) void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const markRead = async (item: NotificationItem) => {
    if (!item.readAt) {
      // Only show it read when the server agreed; a failed mark stays unread.
      const res = await fetch(`/api/v1/notifications/${item.id}/read`, { method: 'POST' }).catch(() => null);
      if (res?.ok) {
        setUnread((n) => Math.max(0, n - 1));
        setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, readAt: new Date().toISOString() } : i)));
      } else {
        setError('That notification could not be marked read.');
      }
    }
    if (isAdminNotificationLink(item.link)) {
      setOpen(false);
      onNavigate(item.link!);
    }
  };

  const markAllRead = async () => {
    const res = await fetch('/api/v1/notifications/read-all', { method: 'POST' }).catch(() => null);
    if (!res?.ok) {
      setError('Notifications could not be marked read.');
      return;
    }
    setUnread(0);
    setItems((prev) => prev.map((i) => ({ ...i, readAt: i.readAt ?? new Date().toISOString() })));
  };

  const loadMore = async () => {
    try {
      const res = await fetch(`/api/v1/notifications?perPage=20&page=${page + 1}`);
      const list = (await res.json()) as { success: boolean; data?: { items: NotificationItem[]; total: number; unread: number } };
      if (!list.success || !list.data) throw new Error('load failed');
      const known = new Set(items.map((i) => i.id));
      setItems((prev) => [...prev, ...list.data!.items.filter((i) => !known.has(i.id))]);
      setTotal(list.data.total);
      setUnread(list.data.unread);
      setPage((p) => p + 1);
    } catch {
      setError('More notifications could not be loaded.');
    }
  };

  const savePreference = async (category: string, patch: Partial<NotificationPreferenceItem>) => {
    setPreferences((prev) => prev.map((p) => (p.category === category ? { ...p, ...patch } : p)));
    const res = await fetch('/api/v1/notifications/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, ...patch }),
    }).catch(() => null);
    if (!res?.ok) {
      setError('That preference could not be saved.');
      void load();
    }
  };

  return (
    <div ref={panelRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setOpen((o) => !o);
          if (!open) void load();
        }}
        aria-label={unreadLabel(unread)}
        aria-expanded={open}
        aria-controls="notification-panel"
        className="relative w-10 h-10 rounded-full glass flex items-center justify-center text-slate-100"
      >
        <Bell className="w-5 h-5" aria-hidden="true" />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          id="notification-panel"
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 top-full mt-2 z-40 w-[min(92vw,24rem)] max-h-[80vh] overflow-y-auto glass-strong rounded-3xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-slate-100">Notifications</h2>
            {unread > 0 && (
              <BusyButton type="button" onClick={() => markAllRead()} className="text-sm underline text-slate-300">
                Mark all read
              </BusyButton>
            )}
          </div>
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          {items.length === 0 ? (
            <p className="text-sm text-slate-400">Nothing yet. Backup failures, dead jobs and new comments will appear here.</p>
          ) : (
            <ul className="space-y-2">
              {items.map((item) => (
                <li key={item.id}>
                  <BusyButton
                    type="button"
                    onClick={() => markRead(item)}
                    className={`w-full text-left p-3 rounded-2xl border text-sm ${item.readAt ? 'border-slate-800 text-slate-400' : 'border-blue-500/40 bg-blue-500/10 text-slate-100'}`}
                  >
                    <span className="font-semibold block">{item.title}</span>
                    {item.body && <span className="block mt-1 text-slate-300">{item.body}</span>}
                    <span className="block mt-1 text-xs text-slate-500">
                      {CATEGORY_LABELS[item.category] ?? item.category} · {adminDateTime(item.createdAt)}
                      {!item.readAt && ' · unread'}
                    </span>
                  </BusyButton>
                </li>
              ))}
            </ul>
          )}
          {items.length < total && (
            <BusyButton type="button" onClick={() => loadMore()} className="w-full text-sm underline text-slate-300">
              Show more ({items.length} of {total})
            </BusyButton>
          )}
          <div className="border-t border-slate-800 pt-3 space-y-2">
            <h3 className="text-sm font-semibold text-slate-100">Email me about</h3>
            {preferences.map((pref) => (
              <div key={pref.category} className="flex items-center justify-between gap-2 text-sm text-slate-200">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={pref.inApp}
                    aria-label={`Show ${CATEGORY_LABELS[pref.category] ?? pref.category} in the bell`}
                    onChange={(e) => void savePreference(pref.category, { inApp: e.target.checked })}
                  />
                  {CATEGORY_LABELS[pref.category] ?? pref.category}
                </label>
                <select
                  aria-label={`Email for ${CATEGORY_LABELS[pref.category] ?? pref.category}`}
                  value={pref.emailMode}
                  onChange={(e) => void savePreference(pref.category, { emailMode: e.target.value as NotificationPreferenceItem['emailMode'] })}
                  className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-200 text-sm"
                >
                  <option value="instant">Email at once</option>
                  <option value="digest">Daily digest</option>
                  <option value="off">No email</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
