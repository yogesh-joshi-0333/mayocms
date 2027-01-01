import { brandStyle, counted, failureMessage } from '../ui';
import { formatSiteDate } from '../../shared/site-date';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, Edit3, Eye, FileText, Loader2, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { ContentPostItem, CustomPostType, SiteBrandingSettings } from '../types';
import { confirmDialog, promptDialog } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { ContentCalendar, type CalendarItem } from './ContentCalendar';
import { BulkBar, BulkResultNotice, PageSizeSelect, SortableHeader, SortButton, bulkResultSummary, canSelectAllMatching, nextSort, parsePageSize, type AdminPageSize } from '../components/AdminList';
import { BusyButton } from '../components/BusyButton';
import { statusLabel } from '../plain-labels';

interface ContentListViewProps {
  postType: CustomPostType;
  settings: SiteBrandingSettings;
  onCreateNew: () => void;
  onEditItem: (postId: string) => void;
  /** False for roles that may not write (e.g. subscriber): no "New" button. */
  canCreate?: boolean;
  /** False for roles that may not edit or restore: no Edit or Restore button. */
  canEdit?: boolean;
  /** False for roles that may not trash or delete: no Trash or Delete button. */
  canDelete?: boolean;
}


export type ContentListSort = 'createdAt-desc' | 'createdAt-asc' | 'updatedAt-asc' | 'updatedAt-desc' | 'publishedAt-desc' | 'publishedAt-asc' | 'title-asc' | 'title-desc' | 'menuOrder-asc';
/** Every order an address may ask for; each one is reachable from its column title. */
export const CONTENT_LIST_SORTS: ContentListSort[] = ['createdAt-desc', 'createdAt-asc', 'updatedAt-asc', 'updatedAt-desc', 'publishedAt-desc', 'publishedAt-asc', 'title-asc', 'title-desc', 'menuOrder-asc'];
export const CONTENT_LIST_STATUSES = ['all', 'published', 'draft', 'pending', 'private', 'scheduled', 'archived', 'trash'];

export interface ContentListFilters { visibility: string; sticky: '' | '1' | '0'; from: string; to: string }
export interface ContentListState extends ContentListFilters { status: string; search: string; page: number; sort: ContentListSort; perPage: AdminPageSize }
const DEFAULT_LIST_STATE: ContentListState = { status: 'all', search: '', page: 1, sort: 'createdAt-desc', perPage: 50, visibility: '', sticky: '', from: '', to: '' };
export const CONTENT_LIST_VISIBILITIES = ['public', 'members', 'password'];

/** A real calendar day as YYYY-MM-DD, or '' — anything else never reaches the API. */
function listDay(value: string | null | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const day = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value ? value : '';
}

/** The extra filters from address/view values; a backwards range is dropped whole. */
function parseListFilters(get: (key: string) => string | null | undefined): ContentListFilters {
  const visibility = get('visibility') ?? '';
  const stickyRaw = get('sticky') ?? '';
  let from = listDay(get('from'));
  let to = listDay(get('to'));
  if (from && to && from > to) { from = ''; to = ''; }
  return {
    visibility: CONTENT_LIST_VISIBILITIES.includes(visibility) ? visibility : '',
    sticky: stickyRaw === '1' || stickyRaw === 'true' ? '1' : stickyRaw === '0' || stickyRaw === 'false' ? '0' : '',
    from,
    to,
  };
}

/**
 * The order after pressing a column title. Date is the default order itself, so it
 * simply flips between newest and oldest first; any other title starts at its
 * first direction, flips, then returns to newest first. Manual order has one
 * direction, so pressing it again returns to newest first.
 */
export function nextContentSort(current: ContentListSort, field: string): ContentListSort {
  const [currentField, currentDirection] = current.split('-') as [string, 'asc' | 'desc'];
  if (field === 'createdAt') return current === 'createdAt-asc' ? 'createdAt-desc' : 'createdAt-asc';
  const next = nextSort({ field: currentField, direction: currentDirection }, field, { field: 'createdAt', direction: 'desc' });
  const value = `${next.field}-${next.direction}` as ContentListSort;
  return CONTENT_LIST_SORTS.includes(value) ? value : DEFAULT_LIST_STATE.sort;
}

/** List state from the address (?status=&search=&page=&sort=), so a reload or a shared link keeps the view. */
export function parseContentListSearch(search: string): ContentListState {
  const params = new URLSearchParams(search);
  const status = params.get('status') ?? '';
  const sort = params.get('sort') ?? '';
  const page = Number.parseInt(params.get('page') ?? '', 10);
  return {
    status: CONTENT_LIST_STATUSES.includes(status) ? status : DEFAULT_LIST_STATE.status,
    search: params.get('search') ?? '',
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    sort: CONTENT_LIST_SORTS.includes(sort as ContentListSort) ? (sort as ContentListSort) : DEFAULT_LIST_STATE.sort,
    perPage: parsePageSize(params.get('perPage')),
    ...parseListFilters((key) => params.get(key)),
  };
}

/** The address query for a list state; defaults are left out so the plain address stays plain. */
export function contentListSearch(state: ContentListState): string {
  const params = new URLSearchParams();
  if (state.status !== DEFAULT_LIST_STATE.status) params.set('status', state.status);
  if (state.search.trim()) params.set('search', state.search.trim());
  if (state.page > 1) params.set('page', String(state.page));
  if (state.sort !== DEFAULT_LIST_STATE.sort) params.set('sort', state.sort);
  if (state.perPage !== DEFAULT_LIST_STATE.perPage) params.set('perPage', String(state.perPage));
  if (state.visibility) params.set('visibility', state.visibility);
  if (state.sticky) params.set('sticky', state.sticky);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  const query = params.toString();
  return query ? `?${query}` : '';
}

/** Query string for one page of the list (the API caps `limit` at 100). */
export function contentListQuery(status: string, search: string, page: number, sort?: ContentListSort, perPage: AdminPageSize = DEFAULT_LIST_STATE.perPage, filters?: Partial<ContentListFilters>): string {
  const params = new URLSearchParams({ status, limit: String(perPage), summary: '1', page: String(Math.max(1, page)) });
  if (search.trim()) params.set('search', search.trim());
  if (filters?.visibility) params.set('visibility', filters.visibility);
  if (filters?.sticky) params.set('sticky', filters.sticky);
  if (filters?.from) params.set('from', filters.from);
  if (filters?.to) params.set('to', filters.to);
  if (sort) {
    const [field, order] = sort.split('-');
    params.set('sort', field!);
    params.set('order', order!);
  }
  return params.toString();
}

/** One saved view as the content-views API returns it. */
export interface SavedContentView { id: string; name: string; postType: string; query: Record<string, string> }

/** The current list as a saved-view query; status/sort/limit always ride along so even the plain list can be saved. */
export function savedViewQuery(state: ContentListState): Record<string, string> {
  const [field, order] = state.sort.split('-');
  const query: Record<string, string> = { status: state.status, sort: field!, order: order!, limit: String(state.perPage) };
  if (state.search.trim()) query.search = state.search.trim();
  if (state.visibility) query.visibility = state.visibility;
  if (state.sticky) query.sticky = state.sticky;
  if (state.from) query.from = state.from;
  if (state.to) query.to = state.to;
  return query;
}

/** A saved view back as list state (page 1); values the list cannot show fall back to the defaults. */
export function stateFromSavedView(query: Record<string, string>): ContentListState {
  const sortField = (query.sort ?? '').replace(/^[+-]/, '');
  const sortOrder = query.order === 'asc' || query.order === 'desc' ? query.order : (query.sort ?? '').startsWith('+') ? 'asc' : 'desc';
  const sort = `${sortField}-${sortOrder}` as ContentListSort;
  return {
    status: CONTENT_LIST_STATUSES.includes(query.status ?? '') ? query.status! : DEFAULT_LIST_STATE.status,
    search: query.search ?? '',
    page: 1,
    sort: CONTENT_LIST_SORTS.includes(sort) ? sort : sortField === 'menuOrder' ? 'menuOrder-asc' : DEFAULT_LIST_STATE.sort,
    perPage: parsePageSize(query.limit),
    ...parseListFilters((key) => query[key]),
  };
}

/**
 * Bulk actions a role may use; the API checks each item again. With the statuses of the selected
 * rows, only the actions that change at least one of them are offered.
 */
export function bulkActionsFor(perms: { canEdit: boolean; canDelete: boolean }, statuses?: string[]): Array<{ value: string; label: string }> {
  const has = (status: string) => !statuses || statuses.includes(status);
  const hasOther = (status: string) => !statuses || statuses.some((s) => s !== status);
  if (statuses?.length && !hasOther('trash')) {
    return [
      ...(perms.canEdit ? [{ value: 'restore', label: 'Restore from trash' }] : []),
      ...(perms.canDelete ? [{ value: 'delete', label: 'Delete for good' }] : []),
    ];
  }
  return [
    ...(perms.canEdit ? [
      ...(hasOther('published') ? [{ value: 'publish', label: 'Publish' }] : []),
      ...(hasOther('draft') ? [{ value: 'unpublish', label: 'Move to draft' }] : []),
      ...(hasOther('archived') ? [{ value: 'archive', label: 'Archive' }] : []),
      ...(has('archived') ? [{ value: 'unarchive', label: 'Unarchive (to draft)' }] : []),
      ...(hasOther('pending') ? [{ value: 'pending', label: 'Submit for review' }] : []),
      ...(hasOther('private') ? [{ value: 'private', label: 'Make private' }] : []),
      ...(has('trash') ? [{ value: 'restore', label: 'Restore from trash' }] : []),
      { value: 'stick', label: 'Stick to the top' },
      { value: 'unstick', label: 'Unstick' },
      { value: 'visibility:public', label: 'Make public' },
      { value: 'visibility:members', label: 'Members only' },
      { value: 'duplicate', label: 'Duplicate as drafts' },
      { value: 'embeds-on', label: 'Embeds: click to load' },
      { value: 'embeds-off', label: 'Embeds: load at once' },
      { value: 'embeds-default', label: 'Embeds: site setting' },
    ] : []),
    ...(perms.canDelete ? [
      { value: 'trash', label: 'Move to trash' },
      { value: 'delete', label: 'Delete for good' },
    ] : []),
  ];
}

/** The request body for one bulk action; the server enum has no `visibility:*` or `embeds-*` values. */
export function bulkRequestBody(action: string, ids: string[]): Record<string, unknown> {
  if (action.startsWith('embeds-')) {
    return { action: 'embeds', ids, embedsClickToLoad: action === 'embeds-on' ? true : action === 'embeds-off' ? false : null };
  }
  if (action.startsWith('visibility:')) {
    return { action: 'visibility', ids, visibility: action.slice('visibility:'.length) };
  }
  return { action, ids };
}

/** One row checkbox toggled; never a duplicate id. */
export function toggleSelection(selected: string[], id: string, checked: boolean): string[] {
  return checked ? (selected.includes(id) ? selected : [...selected, id]) : selected.filter((x) => x !== id);
}

/** Which row buttons a role is offered; the API refuses the rest, so they are not drawn. */
export function contentRowActions(status: string, perms: { canEdit: boolean; canDelete: boolean; canCreate?: boolean }): { edit: boolean; restore: boolean; remove: boolean; duplicate: boolean } {
  return {
    edit: perms.canEdit && status !== 'trash',
    restore: perms.canEdit && status === 'trash',
    remove: perms.canDelete,
    // A copy is a create, and the API refuses copying out of the trash.
    duplicate: !!perms.canCreate && status !== 'trash',
  };
}

/** Answers arrive in any order: only the newest request may change the list. */
export function createLatestGate(): { start: () => number; isLatest: (ticket: number) => boolean } {
  let latest = 0;
  return { start: () => ++latest, isLatest: (ticket) => ticket === latest };
}

interface ContentListPagerProps {
  page: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
}

/** Previous / next buttons under the list; hidden when everything fits on one page. */
/** What the list shows. A failed load must never look like "nothing here yet" (U41). */
export function contentListState(s: { loading: boolean; loadFailed: boolean; count: number }): 'loading' | 'unreachable' | 'empty' | 'table' {
  if (s.loading) return 'loading';
  if (s.loadFailed) return 'unreachable';
  return s.count === 0 ? 'empty' : 'table';
}

export function ContentListUnreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="p-6 rounded-3xl border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm space-y-3">
      <p className="font-medium">Mayo cannot be reached. Your content is safe.</p>
      <p className="text-amber-200/80">Check your connection or wait a moment, then try again.</p>
      <button type="button" onClick={onRetry} className="px-3 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-100">
        Try again
      </button>
    </div>
  );
}

export function ContentListPager({ page, totalPages, total, onPage }: ContentListPagerProps) {
  if (totalPages <= 1) return null;
  const buttonClass =
    'inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed';
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 text-sm text-slate-400">
      <span>
        Page {page} of {totalPages} ({counted(total, 'item')})
      </span>
      <div className="flex gap-2">
        <button type="button" className={buttonClass} disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="w-4 h-4" aria-hidden="true" /> Previous
        </button>
        <button type="button" className={buttonClass} disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
          Next <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

export function ContentListView({
  postType,
  settings,
  onCreateNew,
  onEditItem,
  canCreate = true,
  canEdit = true,
  canDelete = true,
}: ContentListViewProps) {
  const gate = useRef(createLatestGate());
  const [items, setItems] = useState<ContentPostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [undoItem, setUndoItem] = useState<ContentPostItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  // True when the list itself could not be loaded: then "No posts yet" would be a lie.
  const [loadFailed, setLoadFailed] = useState(false);
  // The list view lives in the address, so reload / back / a shared link keep it.
  const [initial] = useState<ContentListState>(() =>
    typeof window === 'undefined' ? DEFAULT_LIST_STATE : parseContentListSearch(window.location.search));
  const [statusFilter, setStatusFilter] = useState<string>(initial.status);
  const [search, setSearch] = useState<string>(initial.search);
  const [page, setPage] = useState(initial.page);
  const [sort, setSort] = useState<ContentListSort>(initial.sort);
  const [perPage, setPerPage] = useState<AdminPageSize>(initial.perPage);
  const [filters, setFilters] = useState<ContentListFilters>({ visibility: initial.visibility, sticky: initial.sticky, from: initial.from, to: initial.to });
  const [savedViews, setSavedViews] = useState<SavedContentView[]>([]);
  const [savedViewId, setSavedViewId] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkAction, setBulkAction] = useState<string>('');
  const [bulkResult, setBulkResult] = useState<string | null>(null);
  const [pagination, setPagination] = useState({ total: 0, totalPages: 1 });
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  // Editorial calendar (task 70): scheduled items on a month grid.
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [calendarItems, setCalendarItems] = useState<CalendarItem[] | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  useEffect(() => {
    if (view !== 'calendar') return;
    let stopped = false;
    setCalendarError(null);
    void Promise.all([
      fetch(`/api/v1/content/${postType.slug}?status=scheduled&limit=100&summary=1&sort=publishedAt&order=asc`),
      // Assignment due dates for this post type (task 70); a failure here only loses the due entries.
      fetch('/api/v1/content/assignments').catch(() => null),
    ])
      .then(async ([res, assignmentsRes]) => {
        const json = (await res.json().catch(() => null)) as { data?: { items: CalendarItem[] } } | null;
        if (stopped) return;
        if (!res.ok || !json?.data) throw new Error('load failed');
        const due: CalendarItem[] = [];
        if (assignmentsRes?.ok) {
          const aJson = (await assignmentsRes.json().catch(() => null)) as { data?: { items: Array<{ postId: string; title: string; status: string; postType: string; dueAt?: string | null; assigneeName: string }> } } | null;
          for (const a of aJson?.data?.items ?? []) {
            if (a.postType === postType.slug && a.dueAt) {
              due.push({ id: a.postId, title: a.title, status: a.status, publishedAt: a.dueAt, kind: 'due', assigneeName: a.assigneeName });
            }
          }
        }
        setCalendarItems([...json.data.items, ...due]);
      })
      .catch(() => { if (!stopped) setCalendarError('The calendar could not be loaded. Check your connection and try again.'); });
    return () => { stopped = true; };
  }, [view, postType.slug]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const query = contentListSearch({ status: statusFilter, search, page, sort, perPage, ...filters });
    if (window.location.search !== query) {
      window.history.replaceState({}, '', `${window.location.pathname}${query}`);
    }
  }, [statusFilter, search, page, sort, perPage, filters]);

  const resetList = () => { setPage(1); setSelected([]); setBulkResult(null); };

  const loadPosts = useCallback(async () => {
    const ticket = gate.current.start();
    setLoading(true);
    setError(null);
    setLoadFailed(false);
    try {
      const res = await fetch(`/api/v1/content/${postType.slug}?${contentListQuery(statusFilter, search, page, sort, perPage, filters)}`);
      const json = (await res.json()) as {
        success: boolean;
        data?: { items: ContentPostItem[]; pagination?: { total: number; totalPages: number } };
        error?: { message: string };
      };
      if (!gate.current.isLatest(ticket)) return; // an older answer must not replace a newer one
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to load content.');
      }
      const totalPages = Math.max(1, json.data.pagination?.totalPages ?? 1);
      // Trashing the last item of the last page leaves it empty: step back to the new last page.
      if (page > totalPages) {
        setPage(totalPages);
        return;
      }
      setItems(json.data.items);
      setPagination({ total: json.data.pagination?.total ?? json.data.items.length, totalPages });
    } catch {
      if (!gate.current.isLatest(ticket)) return;
      setLoadFailed(true);
      setItems([]);
    } finally {
      if (gate.current.isLatest(ticket)) setLoading(false);
    }
  }, [postType.slug, statusFilter, search, page, sort, perPage, filters]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const loadCounts = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/content/${postType.slug}/counts`);
      const json = (await res.json().catch(() => null)) as { data?: Record<string, number> } | null;
      if (res.ok && json?.data) setCounts(json.data);
    } catch { /* counts are a label nicety; the list itself still works */ }
  }, [postType.slug]);
  // Once per finished load of the list, not also before the first one.
  useEffect(() => { if (!loading) void loadCounts(); }, [loadCounts, loading]);

  // Saved views (task 56): my named filter sets for this post type. A failed
  // load only hides the bar's options; the list itself still works.
  const loadSavedViews = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/content-views?postType=${encodeURIComponent(postType.slug)}`);
      const json = (await res.json().catch(() => null)) as { data?: { items: SavedContentView[] } } | null;
      if (res.ok && json?.data) setSavedViews(json.data.items);
    } catch { /* saved views are a convenience, not the list itself */ }
  }, [postType.slug]);
  useEffect(() => { void loadSavedViews(); }, [loadSavedViews]);

  const applySavedView = (id: string) => {
    setSavedViewId(id);
    const view = savedViews.find((v) => v.id === id);
    if (!view) return;
    const state = stateFromSavedView(view.query);
    setStatusFilter(state.status);
    setSearch(state.search);
    setSort(state.sort);
    setPerPage(state.perPage);
    setFilters({ visibility: state.visibility, sticky: state.sticky, from: state.from, to: state.to });
    resetList();
  };

  const saveCurrentView = async () => {
    const name = await promptDialog({ title: 'Save this view', label: 'View name', confirmText: 'Save view' });
    if (!name?.trim()) return;
    const res = await fetch('/api/v1/content-views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        postType: postType.slug,
        query: savedViewQuery({ status: statusFilter, search, page, sort, perPage, ...filters }),
      }),
    });
    if (!res.ok) { setError(await failureMessage(res, 'Could not save the view.')); return; }
    setError(null);
    const json = (await res.json().catch(() => null)) as { data?: { view: SavedContentView } } | null;
    await loadSavedViews();
    if (json?.data?.view) setSavedViewId(json.data.view.id);
    setBulkResult(`View "${name.trim()}" saved.`);
  };

  const deleteSavedView = async () => {
    const view = savedViews.find((v) => v.id === savedViewId);
    if (!view) return;
    const sure = await confirmDialog({ title: `Delete the view "${view.name}"?`, confirmText: 'Delete view', danger: true });
    if (!sure) return;
    const res = await fetch(`/api/v1/content-views/${encodeURIComponent(view.id)}`, { method: 'DELETE' });
    if (!res.ok) { setError(await failureMessage(res, 'Could not delete the view.')); return; }
    setError(null);
    setSavedViewId('');
    await loadSavedViews();
  };

  const handleDuplicate = async (item: ContentPostItem) => {
    const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}/duplicate`, { method: 'POST' });
    if (!res.ok) { setError(await failureMessage(res, 'Could not duplicate the item.')); return; }
    setError(null);
    setBulkResult(`Duplicated "${item.title}" as a draft.`);
    await loadPosts();
  };

  const actions = (item: ContentPostItem) => contentRowActions(item.status, { canEdit, canDelete, canCreate });
  const state = contentListState({ loading, loadFailed, count: items.length });

  const getPublicUrl = (item: ContentPostItem): string => {
    return item.postTypeSlug === 'page' ? `/${item.slug}` : `/${item.postTypeSlug}/${item.slug}`;
  };

  const handleTrashOrDelete = async (item: ContentPostItem) => {
    if (item.status !== 'trash') {
      const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'trash' }),
      });
      if (!res.ok) {
        setError(await failureMessage(res, 'Failed to move to trash.'));
        return;
      }
      setError(null);
      setUndoItem(item);
      await loadPosts();
      return;
    }

    const sure = await confirmDialog({
      title: `Delete "${item.title}" for good?`,
      message: 'It cannot be restored after this.',
      confirmText: 'Delete for good',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, { method: 'DELETE' });
    if (!res.ok) {
      setError(await failureMessage(res, 'Delete failed.'));
      return;
    }
    await loadPosts();
  };

  // In Manual order, arrows swap an item with its neighbour in the same
  // parent group on this page and renumber that group on the server.
  const moveItem = async (item: ContentPostItem, delta: number) => {
    const group = items.filter((x) => (x.parentId ?? null) === (item.parentId ?? null));
    const at = group.findIndex((x) => x.id === item.id);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= group.length) return;
    const next = [...group];
    [next[at], next[to]] = [next[to]!, next[at]!];
    const res = await fetch(`/api/v1/content/${postType.slug}/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: next.map((x) => x.id), parentId: item.parentId ?? null }),
    });
    if (res.ok) { setError(null); await loadPosts(); }
    else setError(await failureMessage(res, 'Failed to change the order.'));
  };

  const handleUndo = async () => {
    if (!undoItem) return;
    const item = undoItem;
    setUndoItem(null);
    await handleRestore(item, item.status);
  };

  const handleRestore = async (item: ContentPostItem, status: string = 'draft') => {
    const res = await fetch(`/api/v1/content/${postType.slug}/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setError(null);
      await loadPosts();
    } else setError(await failureMessage(res, 'Failed to restore the item.'));
  };

  // Rows chosen by "select all matching" may be on other pages: then every action stays on offer.
  const selectedRows = items.filter((i) => selected.includes(i.id));
  const bulkActions = bulkActionsFor({ canEdit, canDelete }, selectedRows.length === selected.length ? selectedRows.map((i) => i.status) : undefined);
  const runBulk = async () => {
    const chosen = bulkActions.find((a) => a.value === bulkAction);
    if (!chosen || selected.length === 0) return;
    const { value: action, label } = chosen;
    const sure = await confirmDialog({
      title: `${label}: ${selected.length} item${selected.length === 1 ? '' : 's'}?`,
      message: action === 'delete' ? 'They cannot be restored after this.' : undefined,
      confirmText: label,
      danger: action === 'delete' || action === 'trash',
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/content/${postType.slug}/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bulkRequestBody(action, selected)),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Bulk action failed.'));
      return;
    }
    const json = (await res.json()) as { data: { ok: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string }> } };
    setBulkResult(`${label}: ${bulkResultSummary(json.data.results)}`);
    setSelected([]);
    setBulkAction('');
    await loadPosts();
  };

  const [sortField, sortDirection] = sort.split('-') as [string, 'asc' | 'desc'];
  const sortByHeader = (field: string) => {
    setSort(nextContentSort(sort, field));
    resetList();
  };
  // Select every row matching the current filter, up to the bulk endpoint's
  // 200-id cap; the bar says so plainly when more than 200 match.
  const selectAllMatching = async () => {
    const ids: string[] = [];
    for (let p = 1; ids.length < 200; p += 1) {
      const res = await fetch(`/api/v1/content/${postType.slug}?${contentListQuery(statusFilter, search, p, sort, 100, filters)}`);
      if (!res.ok) { setError(await failureMessage(res, 'Could not select all matching items.')); return; }
      const json = (await res.json()) as { data: { items: Array<{ id: string }> } };
      ids.push(...json.data.items.map((i) => i.id));
      if (json.data.items.length < 100) break;
    }
    setSelected([...new Set(ids)].slice(0, 200));
  };

  const emptyTrash = async () => {
    const sure = await confirmDialog({
      title: `Empty the trash?`,
      message: 'Every trashed item here is deleted for good. It cannot be restored after this.',
      confirmText: 'Empty trash',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/content/${postType.slug}/empty-trash`, { method: 'POST' });
    if (!res.ok) { setError(await failureMessage(res, 'Could not empty the trash.')); return; }
    const json = (await res.json()) as { data: { deleted: number; skipped?: number } };
    setBulkResult(`${json.data.deleted} item${json.data.deleted === 1 ? '' : 's'} deleted for good.${json.data.skipped ? ` ${json.data.skipped} kept: only their owner or an editor can delete them.` : ''}`);
    setSelected([]);
    await loadPosts();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <FileText className="w-6 h-6 text-blue-400" /> {postType.pluralName}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {postType.description || `Manage all ${postType.pluralName.toLowerCase()}.`}
          </p>
        </div>

        {canCreate && (
        <button
          type="button"
          onClick={onCreateNew}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" /> New {postType.singularName}
        </button>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" aria-hidden="true" />
          <input
            type="text"
            aria-label={`Search ${postType.pluralName.toLowerCase()}`}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              resetList();
            }}
            placeholder={`Search ${postType.pluralName.toLowerCase()}...`}
            className="w-full pl-10 pr-4 py-2 rounded bg-slate-900 border border-slate-800 text-slate-100 text-sm"
          />
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            resetList();
          }}
          className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          {([['all', 'All Statuses'], ['published', 'Published'], ['draft', 'Draft'], ['pending', 'Pending review'], ['private', 'Private'], ['scheduled', 'Scheduled'], ['archived', 'Archived'], ['trash', 'Trash']] as const).map(([value, label]) => (
            <option key={value} value={value}>{label}{counts ? ` (${counts[value] ?? 0})` : ''}</option>
          ))}
        </select>
        <div className="flex rounded border border-slate-800 overflow-hidden" role="group" aria-label="List or calendar">
          {(['list', 'calendar'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
              className={`px-3.5 py-2 text-sm capitalize ${view === v ? 'bg-slate-100 text-slate-900 font-semibold' : 'bg-slate-900 text-slate-200 hover:bg-slate-800'}`}>
              {v}
            </button>
          ))}
        </div>
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); resetList(); }} />
      </div>
      <div className="flex flex-col sm:flex-row flex-wrap gap-3">
        <select
          aria-label="Filter by visibility"
          value={filters.visibility}
          onChange={(e) => { setFilters((f) => ({ ...f, visibility: e.target.value })); resetList(); }}
          className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          <option value="">Any visibility</option>
          <option value="public">Public</option>
          <option value="members">Members only</option>
          <option value="password">Password protected</option>
        </select>
        <select
          aria-label="Filter by sticky"
          value={filters.sticky}
          onChange={(e) => { setFilters((f) => ({ ...f, sticky: e.target.value as ContentListFilters['sticky'] })); resetList(); }}
          className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          <option value="">Sticky or not</option>
          <option value="1">Sticky only</option>
          <option value="0">Not sticky</option>
        </select>
        <label className="inline-flex items-center gap-2 text-sm text-slate-400">
          From
          <input type="date" aria-label="Created from" value={filters.from} max={filters.to || undefined}
            onChange={(e) => { const from = e.target.value; setFilters((f) => ({ ...f, from, to: f.to && from && f.to < from ? '' : f.to })); resetList(); }}
            className="px-3 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm" />
        </label>
        <label className="inline-flex items-center gap-2 text-sm text-slate-400">
          To
          <input type="date" aria-label="Created to" value={filters.to} min={filters.from || undefined}
            onChange={(e) => { const to = e.target.value; setFilters((f) => ({ ...f, to, from: f.from && to && f.from > to ? '' : f.from })); resetList(); }}
            className="px-3 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm" />
        </label>
        {(filters.visibility || filters.sticky || filters.from || filters.to) && (
          <button type="button" onClick={() => { setFilters({ visibility: '', sticky: '', from: '', to: '' }); resetList(); }}
            className="px-3 py-2 text-sm text-slate-300 underline">
            Clear filters
          </button>
        )}
        {(canCreate || canEdit) && (
        <span className="inline-flex items-center gap-2 sm:ml-auto">
          <select
            aria-label="Saved views"
            value={savedViewId}
            onChange={(e) => applySavedView(e.target.value)}
            className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
          >
            <option value="">Saved views…</option>
            {savedViews.map((view) => (
              <option key={view.id} value={view.id}>{view.name}</option>
            ))}
          </select>
          <BusyButton type="button" onClick={() => saveCurrentView()}
            className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 hover:bg-slate-800 text-sm">
            Save view
          </BusyButton>
          {savedViewId && (
            <BusyButton type="button" onClick={() => deleteSavedView()}
              className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-red-300 hover:bg-slate-800 text-sm">
              Delete view
            </BusyButton>
          )}
        </span>
        )}
      </div>

      <BulkBar
        selectedCount={selected.length}
        total={pagination.total}
        actions={bulkActions}
        action={bulkAction}
        onAction={setBulkAction}
        onApply={runBulk}
        onClear={() => setSelected([])}
        {...(canSelectAllMatching(selected, items.map((i) => i.id), pagination.total) ? { onSelectAllMatching: () => void selectAllMatching() } : {})}
      />
      {statusFilter === 'trash' && canDelete && (counts?.trash ?? items.length) > 0 && (
        <div>
          <BusyButton type="button" onClick={() => emptyTrash()} className="inline-flex items-center gap-2 px-3.5 py-2 rounded bg-red-500/15 text-red-300 hover:bg-red-500/25 text-sm font-medium">
            <Trash2 className="w-4 h-4" /> Empty trash{counts ? ` (${counts.trash})` : ''}
          </BusyButton>
        </div>
      )}
      <BulkResultNotice result={bulkResult} />

      {undoItem && !error && (
        <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm flex items-center justify-between gap-3">
          <span>Moved &quot;{undoItem.title}&quot; to Trash.</span>
          <span className="flex gap-3">
            <button type="button" onClick={() => void handleUndo()} className="underline font-medium">Undo</button>
            <button type="button" onClick={() => setUndoItem(null)} className="underline text-emerald-400/70">Dismiss</button>
          </span>
        </div>
      )}

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {view === 'calendar' ? (
        calendarError ? (
          <div role="alert" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm">{calendarError}</div>
        ) : calendarItems === null ? (
          <div className="flex items-center justify-center py-12 text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading calendar...
          </div>
        ) : (
          <>
            <ContentCalendar items={calendarItems} timezone={settings.timezone} onEditItem={onEditItem} />
            {calendarItems.length >= 100 && (
              <p className="text-xs text-slate-500">Showing the first 100 scheduled items. Use the Scheduled filter in list view for the rest.</p>
            )}
          </>
        )
      ) : state === 'loading' ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading {postType.pluralName.toLowerCase()}...
        </div>
      ) : state === 'unreachable' ? (
        <ContentListUnreachable onRetry={() => void loadPosts()} />
      ) : state === 'empty' ? (
        search.trim() || statusFilter !== 'all' || filters.visibility || filters.sticky || filters.from || filters.to ? (
          <EmptyState
            title="Nothing matches"
            purpose="No items match this search and filter. Try a different search, or clear the filter."
          />
        ) : (
          <EmptyState
            title={`No ${postType.pluralName.toLowerCase()} yet.`}
            purpose={`Your ${postType.pluralName.toLowerCase()} will be listed here.`}
            actionLabel={canCreate ? `New ${postType.singularName}` : undefined}
            onAction={canCreate ? onCreateNew : undefined}
          />
        )
      ) : (
        <div className="rounded-3xl glass overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
              <tr>
                {bulkActions.length > 0 && (
                  <th className="px-2.5 sm:px-5 py-3.5">
                    <input
                      type="checkbox"
                      aria-label="Select all on this page"
                      checked={items.length > 0 && items.every((i) => selected.includes(i.id))}
                      onChange={(e) => setSelected(e.target.checked ? items.map((i) => i.id) : [])}
                    />
                  </th>
                )}
                <SortableHeader field="title" label="Title" sort={{ field: sortField, direction: sortDirection }} onSort={sortByHeader} />
                <th className="px-2.5 sm:px-5 py-3.5">Status</th>
                <th className="px-2.5 sm:px-5 py-3.5 hidden md:table-cell">Author</th>
                <SortableHeader field="updatedAt" label="Updated" sort={{ field: sortField, direction: sortDirection }} onSort={sortByHeader} className="hidden md:table-cell" />
                <SortableHeader field="createdAt" label="Date" sort={{ field: sortField, direction: sortDirection }} onSort={sortByHeader} className="hidden lg:table-cell" />
                <SortableHeader field="publishedAt" label="Published" sort={{ field: sortField, direction: sortDirection }} onSort={sortByHeader} className="hidden lg:table-cell" />
                <th className="px-2.5 sm:px-5 py-3.5 text-right">
                  <span className="inline-flex items-center justify-end gap-3 whitespace-nowrap">
                    <SortButton field="menuOrder" label="Order" sort={{ field: sortField, direction: sortDirection }} onSort={sortByHeader} />
                    Actions
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-800/30">
                  {bulkActions.length > 0 && (
                    <td className="px-2.5 sm:px-5 py-3.5">
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.title}`}
                        checked={selected.includes(item.id)}
                        onChange={(e) => setSelected((prev) => toggleSelection(prev, item.id, e.target.checked))}
                      />
                    </td>
                  )}
                  <td className="px-2.5 sm:px-5 py-3.5">
                    {item.status === 'trash' || !canEdit ? (
                      <p className="font-medium text-slate-100">{item.title}</p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onEditItem(item.id)}
                        className="font-medium text-slate-100 text-left hover:underline"
                      >
                        {item.title}
                      </button>
                    )}
                    <p className="text-xs text-slate-400 font-mono">/{item.slug}</p>
                  </td>
                  <td className="px-2.5 sm:px-5 py-3.5">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${
                        item.status === 'published'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {statusLabel(item.status)}
                    </span>
                    {(item.visibility === 'password' || item.visibility === 'members') && (
                      <span className="block mt-1 text-xs text-slate-400">
                        {item.visibility === 'password' ? 'Password protected' : 'Members only'}
                      </span>
                    )}
                  </td>
                  <td className="px-2.5 sm:px-5 py-3.5 text-slate-300 hidden md:table-cell">{item.author.displayName}</td>
                  <td className="px-2.5 sm:px-5 py-3.5 text-slate-400 text-xs whitespace-nowrap hidden md:table-cell">
                    {formatSiteDate(item.updatedAt, settings)}
                  </td>
                  <td className="px-2.5 sm:px-5 py-3.5 text-slate-400 text-xs whitespace-nowrap hidden lg:table-cell">
                    {formatSiteDate(item.createdAt, settings)}
                  </td>
                  <td className="px-2.5 sm:px-5 py-3.5 text-slate-400 text-xs whitespace-nowrap hidden lg:table-cell">
                    {item.publishedAt ? formatSiteDate(item.publishedAt, settings) : '—'}
                  </td>
                  <td className="px-2.5 sm:px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
                      {sort === 'menuOrder-asc' && canEdit && (
                        <>
                          <BusyButton type="button" onClick={() => moveItem(item, -1)}
                            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                            title={`Move ${item.title} up`} aria-label={`Move ${item.title} up`}>
                            <ChevronUp className="w-4 h-4" />
                          </BusyButton>
                          <BusyButton type="button" onClick={() => moveItem(item, 1)}
                            className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                            title={`Move ${item.title} down`} aria-label={`Move ${item.title} down`}>
                            <ChevronDown className="w-4 h-4" />
                          </BusyButton>
                        </>
                      )}
                      {item.status === 'published' && (
                        <a
                          href={getPublicUrl(item)}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10"
                          title={`View ${item.title}`}
                          aria-label={`View ${item.title}`}
                        >
                          <Eye className="w-4 h-4" />
                        </a>
                      )}
                      {actions(item).duplicate && (
                        <BusyButton
                          type="button"
                          onClick={() => handleDuplicate(item)}
                          className="p-1.5 rounded text-slate-400 hover:text-blue-400 hover:bg-blue-500/10"
                          title={`Duplicate ${item.title}`}
                          aria-label={`Duplicate ${item.title}`}
                        >
                          <Copy className="w-4 h-4" />
                        </BusyButton>
                      )}
                      {actions(item).restore && (
                        <BusyButton
                          type="button"
                          onClick={() => handleRestore(item)}
                          className="p-1.5 rounded text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10"
                          title={`Restore ${item.title}`}
                          aria-label={`Restore ${item.title}`}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </BusyButton>
                      )}
                      {canEdit && (
                      <button
                        type="button"
                        onClick={() => onEditItem(item.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-blue-400 hover:bg-blue-500/10"
                        title={`Edit ${item.title}`}
                        aria-label={`Edit ${item.title}`}
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      )}
                      {actions(item).remove && (
                      <BusyButton
                        type="button"
                        onClick={() => handleTrashOrDelete(item)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        title={
                          item.status === 'trash'
                            ? `Delete permanently`
                            : `Move ${item.title} to Trash`
                        }
                        aria-label={`Delete ${item.title}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </BusyButton>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ContentListPager page={page} totalPages={pagination.totalPages} total={pagination.total} onPage={(next) => { setPage(next); setSelected([]); }} />
    </div>
  );
}
