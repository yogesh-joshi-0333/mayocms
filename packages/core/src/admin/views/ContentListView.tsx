import { brandStyle, failureMessage } from '../ui';
import { formatSiteDate } from '../../shared/site-date';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Edit3, Eye, FileText, Loader2, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import type { ContentPostItem, CustomPostType, SiteBrandingSettings } from '../types';
import { confirmDialog } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';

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

const PAGE_SIZE = 50;

/** Query string for one page of the list (the API caps `limit` at 100). */
export function contentListQuery(status: string, search: string, page: number): string {
  const params = new URLSearchParams({ status, limit: String(PAGE_SIZE), summary: '1', page: String(Math.max(1, page)) });
  if (search.trim()) params.set('search', search.trim());
  return params.toString();
}

/** Which row buttons a role is offered; the API refuses the rest, so they are not drawn. */
export function contentRowActions(status: string, perms: { canEdit: boolean; canDelete: boolean }): { edit: boolean; restore: boolean; remove: boolean } {
  return { edit: perms.canEdit && status !== 'trash', restore: perms.canEdit && status === 'trash', remove: perms.canDelete };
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
        Page {page} of {totalPages} ({total} items)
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
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState({ total: 0, totalPages: 1 });

  const loadPosts = useCallback(async () => {
    const ticket = gate.current.start();
    setLoading(true);
    setError(null);
    setLoadFailed(false);
    try {
      const res = await fetch(`/api/v1/content/${postType.slug}?${contentListQuery(statusFilter, search, page)}`);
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
  }, [postType.slug, statusFilter, search, page]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const actions = (item: ContentPostItem) => contentRowActions(item.status, { canEdit, canDelete });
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
              setPage(1);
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
            setPage(1);
          }}
          className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          <option value="all">All Statuses</option>
          <option value="published">Published</option>
          <option value="draft">Draft</option>
          <option value="archived">Archived</option>
          <option value="trash">Trash</option>
        </select>
      </div>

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
        <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {state === 'loading' ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading {postType.pluralName.toLowerCase()}...
        </div>
      ) : state === 'unreachable' ? (
        <ContentListUnreachable onRetry={() => void loadPosts()} />
      ) : state === 'empty' ? (
        <EmptyState
          title={`No ${postType.pluralName.toLowerCase()} yet.`}
          purpose={`Your ${postType.pluralName.toLowerCase()} will be listed here.`}
          actionLabel={canCreate ? `New ${postType.singularName}` : undefined}
          onAction={canCreate ? onCreateNew : undefined}
        />
      ) : (
        <div className="rounded-3xl glass overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
              <tr>
                <th className="px-5 py-3.5">Title</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5">Author</th>
                <th className="px-5 py-3.5">Updated</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3.5">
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
                  <td className="px-5 py-3.5">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${
                        item.status === 'published'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-slate-300">{item.author.displayName}</td>
                  <td className="px-5 py-3.5 text-slate-400 text-xs">
                    {formatSiteDate(item.updatedAt, settings)}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1">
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
                      {actions(item).restore && (
                        <button
                          type="button"
                          onClick={() => void handleRestore(item)}
                          className="p-1.5 rounded text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10"
                          title={`Restore ${item.title}`}
                          aria-label={`Restore ${item.title}`}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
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
                      <button
                        type="button"
                        onClick={() => void handleTrashOrDelete(item)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        title={
                          item.status === 'trash'
                            ? `Delete permanently`
                            : `Move ${item.title} to Trash`
                        }
                        aria-label={`Delete ${item.title}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ContentListPager page={page} totalPages={pagination.totalPages} total={pagination.total} onPage={setPage} />
    </div>
  );
}
