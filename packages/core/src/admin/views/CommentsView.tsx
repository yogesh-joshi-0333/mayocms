import { useCallback, useEffect, useState } from 'react';
import { failureMessage } from '../ui';
import { Check, Loader2, MessageSquare, ShieldAlert, Trash2 } from 'lucide-react';
import { EmptyState } from '../components/EmptyState';
import { BulkBar, BulkResultNotice, PageSizeSelect, bulkResultSummary, type AdminPageSize } from '../components/AdminList';
import { confirmDialog } from '../components/Dialog';

interface CommentRow {
  id: string;
  postTitle: string;
  postSlug: string;
  postTypeSlug: string;
  authorName: string;
  authorEmail: string;
  content: string;
  status: 'approved' | 'pending' | 'spam' | 'trash';
  createdAt: string;
}

export function CommentsView() {
  const [items, setItems] = useState<CommentRow[]>([]);
  const [filter, setFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkAction, setBulkAction] = useState('');
  const [bulkResult, setBulkResult] = useState<string | null>(null);

  const loadComments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/v1/comments?status=${filter}&page=${page}&perPage=${perPage}`);
      const json = (await res.json()) as { success: boolean; data?: { items: CommentRow[]; total: number }; error?: { message?: string } };
      if (res.ok && json.success && json.data) {
        setItems(json.data.items);
        setTotal(json.data.total);
        // The last comment on a page was removed: step back to the new last page.
        if (json.data.items.length === 0 && page > 1) setPage(page - 1);
      } else {
        setError(json.error?.message ?? 'Could not load the comments.');
      }
    } catch {
      setError('Could not load the comments. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, [filter, page, perPage]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const handleModerate = async (id: string, status: CommentRow['status']) => {
    const res = await fetch(`/api/v1/comments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not update the comment.'));
      return;
    }
    await loadComments();
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/v1/comments/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not delete the comment.'));
      return;
    }
    await loadComments();
  };

  const bulkActions = [
    { value: 'approved', label: 'Approve' },
    { value: 'pending', label: 'Move to pending' },
    { value: 'spam', label: 'Mark as spam' },
    { value: 'trash', label: 'Move to trash' },
    { value: 'delete', label: 'Delete for good' },
  ];
  const runBulk = async () => {
    const action = bulkAction || bulkActions[0]!.value;
    const label = bulkActions.find((a) => a.value === action)?.label ?? action;
    const sure = await confirmDialog({
      title: `${label}: ${selected.length} comment${selected.length === 1 ? '' : 's'}?`,
      message: action === 'delete' ? 'They cannot be restored after this.' : undefined,
      confirmText: label,
      danger: action === 'delete' || action === 'trash' || action === 'spam',
    });
    if (!sure) return;
    const res = await fetch('/api/v1/comments/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ids: selected }),
    });
    if (!res.ok) { setError(await failureMessage(res, 'Bulk action failed.')); return; }
    const json = (await res.json()) as { data: { results: Array<{ id: string; ok: boolean; error?: string }> } };
    setBulkResult(bulkResultSummary(json.data.results));
    setSelected([]);
    await loadComments();
  };

  const tabs = ['all', 'pending', 'approved', 'spam', 'trash'] as const;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <MessageSquare className="w-6 h-6 text-blue-400" /> Comments
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Approve, moderate, or mark visitor comments as spam.
        </p>
      </div>

      <div className="flex gap-2 flex-wrap">
        {tabs.map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => {
              setFilter(tab);
              setPage(1);
              setSelected([]);
              setBulkResult(null);
            }}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold capitalize transition ${
              filter === tab
                ? 'bg-blue-600 text-white'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            aria-label="Select all comments on this page"
            checked={items.length > 0 && items.every((c) => selected.includes(c.id))}
            onChange={(e) => setSelected(e.target.checked ? items.map((c) => c.id) : [])}
          />
          Select page
        </label>
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); setPage(1); setSelected([]); }} />
      </div>
      <BulkBar
        selectedCount={selected.length}
        total={total}
        actions={bulkActions}
        action={bulkAction}
        onAction={setBulkAction}
        onApply={() => void runBulk()}
        onClear={() => setSelected([])}
      />
      <BulkResultNotice result={bulkResult} />

      {error && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading comments...
        </div>
      ) : items.length === 0 ? (
        <EmptyState title="No comments in this view." purpose="Comments left by visitors appear here so you can approve, reply to or remove them." />
      ) : (
        <div className="space-y-3">
          {items.map((c) => (
            <div
              key={c.id}
              className="rounded-3xl glass p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
            >
              <input
                type="checkbox"
                aria-label={`Select comment by ${c.authorName}`}
                checked={selected.includes(c.id)}
                onChange={(e) => setSelected((prev) => (e.target.checked ? [...new Set([...prev, c.id])] : prev.filter((x) => x !== c.id)))}
              />
              <div className="space-y-1 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-sm text-slate-100">{c.authorName}</span>
                  <span className="text-xs text-slate-400">({c.authorEmail})</span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 capitalize">
                    {c.status}
                  </span>
                </div>
                <p className="text-sm text-slate-200">{c.content}</p>
                <p className="text-xs text-slate-400">
                  On: <span className="text-slate-300">{c.postTitle}</span> •{' '}
                  {new Date(c.createdAt).toLocaleString()}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {c.status !== 'approved' && (
                  <button
                    type="button"
                    onClick={() => void handleModerate(c.id, 'approved')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 text-xs font-medium"
                  >
                    <Check className="w-3.5 h-3.5" /> Approve
                  </button>
                )}
                {c.status !== 'spam' && (
                  <button
                    type="button"
                    onClick={() => void handleModerate(c.id, 'spam')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 text-xs font-medium"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" /> Spam
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleDelete(c.id)}
                  className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                  aria-label="Delete comment"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {total > perPage && (
        <nav aria-label="Comment pages" className="flex items-center justify-between text-sm text-slate-300">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3.5 py-1.5 rounded bg-slate-800 disabled:opacity-50"
          >
            Previous
          </button>
          <span>
            Page {page} of {Math.max(1, Math.ceil(total / perPage))} ({total} comments)
          </span>
          <button
            type="button"
            disabled={page * perPage >= total || loading}
            onClick={() => setPage((p) => p + 1)}
            className="px-3.5 py-1.5 rounded bg-slate-800 disabled:opacity-50"
          >
            Next
          </button>
        </nav>
      )}
    </div>
  );
}
