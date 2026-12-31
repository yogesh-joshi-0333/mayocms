import { useCallback, useEffect, useState } from 'react';
import { failureMessage } from '../ui';
import { Check, Loader2, MessageSquare, Pencil, Reply, ShieldAlert, Trash2 } from 'lucide-react';
import { EmptyState, LoadErrorState } from '../components/EmptyState';
import { BulkBar, BulkResultNotice, PageSizeSelect, bulkResultSummary, type AdminPageSize } from '../components/AdminList';
import { confirmDialog } from '../components/Dialog';
import { statusLabel } from '../plain-labels';
import { BusyButton } from '../components/BusyButton';

interface CommentRow {
  id: string;
  postTitle: string;
  postSlug: string;
  postTypeSlug: string;
  authorName: string;
  authorEmail: string;
  content: string;
  status: 'approved' | 'pending' | 'spam' | 'trash';
  parentId: string | null;
  createdAt: string;
}

export function CommentsView() {
  const [items, setItems] = useState<CommentRow[]>([]);
  const [filter, setFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState('');
  // Last moderation, so it can be undone instead of hunting for the comment again (U42).
  const [notice, setNotice] = useState<{ text: string; undoId: string; undoStatus: CommentRow['status'] } | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<CommentRow | null>(null);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  const [bulkAction, setBulkAction] = useState('');
  const [bulkResult, setBulkResult] = useState<string | null>(null);

  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);

  const loadComments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const countsRes = await fetch('/api/v1/comments/counts').catch(() => null);
      if (countsRes?.ok) {
        const countsJson = (await countsRes.json().catch(() => null)) as { data?: Record<string, number> } | null;
        if (countsJson?.data) setCounts(countsJson.data);
      }
      const res = await fetch(`/api/v1/comments?status=${filter}&page=${page}&perPage=${perPage}`);
      const json = (await res.json()) as { success: boolean; data?: { items: CommentRow[]; total: number }; error?: { message?: string } };
      if (res.ok && json.success && json.data) {
        setItems(json.data.items);
        setLoadFailed(false);
        setSelected(new Set());
        setTotal(json.data.total);
        // The last comment on a page was removed: step back to the new last page.
        if (json.data.items.length === 0 && page > 1) setPage(page - 1);
      } else {
        setError(json.error?.message ?? 'Could not load the comments.');
        setLoadFailed(true);
      }
    } catch {
      setError('Could not load the comments. Check your connection and try again.');
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [filter, page, search, perPage]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const patchStatus = async (id: string, status: CommentRow['status']): Promise<boolean> => {
    const res = await fetch(`/api/v1/comments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not update the comment.'));
      return false;
    }
    setError('');
    return true;
  };

  const handleModerate = async (comment: CommentRow, status: CommentRow['status']) => {
    if (!(await patchStatus(comment.id, status))) return;
    setNotice({
      text:
        status === 'approved'
          ? `Approved the comment from ${comment.authorName}.`
          : status === 'spam'
            ? `Moved the comment from ${comment.authorName} to Spam.`
            : `Moved the comment from ${comment.authorName} back to waiting for approval.`,
      undoId: comment.id,
      undoStatus: comment.status,
    });
    await loadComments();
  };

  const handleEditSave = async () => {
    if (!editing) return;
    const res = await fetch(`/api/v1/comments/${editing.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        authorName: editing.authorName,
        authorEmail: editing.authorEmail,
        content: editing.content,
      }),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not save the comment.'));
      return;
    }
    setEditing(null);
    await loadComments();
  };

  const handleReply = async (id: string) => {
    const res = await fetch(`/api/v1/comments/${id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: replyText }),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not post the reply.'));
      return;
    }
    setReplyingTo(null);
    setReplyText('');
    await loadComments();
  };

  const handleDelete = async (id: string) => {
    const sure = await confirmDialog({
      title: 'Delete this comment?',
      message: 'It cannot be restored after this.',
      confirmText: 'Delete',
      danger: true,
    });
    if (!sure) return;
    const res = await fetch(`/api/v1/comments/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not delete the comment.'));
      return;
    }
    setNotice(null);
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
      title: `${label}: ${selected.size} comment${selected.size === 1 ? '' : 's'}?`,
      message: action === 'delete' ? 'They cannot be restored after this.' : undefined,
      confirmText: label,
      danger: action === 'delete' || action === 'trash' || action === 'spam',
    });
    if (!sure) return;
    const res = await fetch('/api/v1/comments/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ids: [...selected] }),
    });
    if (!res.ok) { setError(await failureMessage(res, 'Bulk action failed.')); return; }
    const json = (await res.json()) as { data: { results: Array<{ id: string; ok: boolean; error?: string }> } };
    setBulkResult(bulkResultSummary(json.data.results));
    setSelected(new Set());
    await loadComments();
  };

  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const handleBulk = async (action: CommentRow['status'] | 'delete') => {
    if (action === 'delete' || action === 'trash' || action === 'spam') {
      const sure = await confirmDialog({
        title: `${action === 'delete' ? 'Delete' : action === 'trash' ? 'Move to trash' : 'Mark as spam'}: ${selected.size} comment${selected.size === 1 ? '' : 's'}?`,
        message: action === 'delete' ? 'They cannot be restored after this.' : undefined,
        confirmText: action === 'delete' ? 'Delete' : action === 'trash' ? 'Move to trash' : 'Mark as spam',
        danger: true,
      });
      if (!sure) return;
    }
    const res = await fetch('/api/v1/comments/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...selected], action }),
    });
    if (!res.ok) {
      setError(await failureMessage(res, 'Could not update the selected comments.'));
      return;
    }
    await loadComments();
  };

  const handleUndo = async () => {
    if (!notice) return;
    if (await patchStatus(notice.undoId, notice.undoStatus)) {
      setNotice(null);
      await loadComments();
    }
  };

  const handleEmpty = async () => {
    if (filter !== 'spam' && filter !== 'trash') return;
    const sure = await confirmDialog({
      title: `Empty ${filter}?`,
      message: `Every ${filter} comment is deleted for good. It cannot be restored after this.`,
      confirmText: `Empty ${filter}`,
      danger: true,
    });
    if (!sure) return;
    const res = await fetch('/api/v1/comments/empty', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: filter }),
    });
    if (!res.ok) { setError(await failureMessage(res, 'Could not empty this view.')); return; }
    setPage(1);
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
              setSelected(new Set());
              setBulkResult(null);
            }}
            aria-pressed={filter === tab}
            className={`px-3.5 py-1.5 rounded text-xs font-semibold transition ${
              filter === tab
                ? 'bg-slate-800 text-slate-100 border border-slate-300'
                : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
            }`}
          >
            {tab}{counts[tab] !== undefined ? ` (${counts[tab]})` : ''}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            aria-label="Select all comments on this page"
            checked={items.length > 0 && items.every((c) => selected.has(c.id))}
            onChange={(e) => setSelected(e.target.checked ? new Set(items.map((c) => c.id)) : new Set())}
          />
          Select page
        </label>
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); setPage(1); setSelected(new Set()); }} />
      </div>
      <BulkBar
        selectedCount={selected.size}
        total={total}
        actions={bulkActions}
        action={bulkAction}
        onAction={setBulkAction}
        onApply={() => void runBulk()}
        onClear={() => setSelected(new Set())}
      />
      <BulkResultNotice result={bulkResult} />

      <div className="flex gap-2 flex-wrap items-center">
        <input
          type="search"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Search name, email, text or post"
          aria-label="Search comments"
          className="px-3 py-1.5 rounded text-sm bg-slate-900 text-slate-200 border border-slate-800 min-w-64"
        />
        {selected.size > 0 && (
          <>
            <span className="text-sm text-slate-400">{selected.size} selected</span>
            <BusyButton type="button" onClick={() => handleBulk('approved')} className="px-3 py-1.5 rounded text-xs font-semibold bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25">Approve</BusyButton>
            <BusyButton type="button" onClick={() => handleBulk('spam')} className="px-3 py-1.5 rounded text-xs font-semibold bg-amber-500/15 text-amber-300 hover:bg-amber-500/25">Spam</BusyButton>
            <BusyButton type="button" onClick={() => handleBulk('trash')} className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Trash</BusyButton>
            <BusyButton type="button" onClick={() => handleBulk('delete')} className="px-3 py-1.5 rounded text-xs font-semibold bg-red-500/15 text-red-400 hover:bg-red-500/25">Delete</BusyButton>
          </>
        )}
      </div>

      {(filter === 'spam' || filter === 'trash') && total > 0 && (
        <div>
          <BusyButton type="button" onClick={() => handleEmpty()} className="inline-flex items-center gap-2 px-3.5 py-2 rounded bg-red-500/15 text-red-300 hover:bg-red-500/25 text-sm font-medium">
            <Trash2 className="w-4 h-4" /> Empty {filter} ({total})
          </BusyButton>
        </div>
      )}

      {error && !(loadFailed && items.length === 0) && <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">{error}</div>}

      {notice && (
        <div role="status" className="flex flex-wrap items-center gap-3 p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 text-sm">
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => void handleUndo()} className="px-3 py-1.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 font-semibold">
            Undo
          </button>
          <button type="button" onClick={() => setNotice(null)} className="px-3 py-1.5 rounded hover:bg-emerald-500/20 font-medium">
            Dismiss
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading comments...
        </div>
      ) : loadFailed && items.length === 0 ? (
        <LoadErrorState what="comments" detail={error} onRetry={() => void loadComments()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={filter === 'pending' ? 'Nothing is waiting for approval.' : 'No comments in this view.'}
          purpose="Comments left by visitors appear here so you can approve, reply to or remove them."
          {...(filter !== 'all' ? { actionLabel: 'Show all comments', onAction: () => { setFilter('all'); setPage(1); } } : {})}
        />
      ) : (
        <div className="space-y-3">
          {items.map((c) => (
            <div
              key={c.id}
              className="rounded-3xl glass p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
            >
              <div className="space-y-1 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={() => toggleSelected(c.id)}
                    aria-label={`Select comment by ${c.authorName}`}
                  />
                  <span className="font-semibold text-sm text-slate-100">{c.authorName}</span>
                  <span className="text-xs text-slate-400">({c.authorEmail})</span>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                    {statusLabel(c.status)}
                  </span>
                  {c.parentId && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">reply</span>
                  )}
                </div>
                <p className="text-sm text-slate-200">{c.content}</p>
                <p className="text-xs text-slate-400">
                  On: <span className="text-slate-300">{c.postTitle}</span> •{' '}
                  {new Date(c.createdAt).toLocaleString()}
                </p>
                {editing?.id === c.id && (
                  <div className="space-y-2 pt-2">
                    <div className="flex gap-2 flex-wrap">
                      <input
                        value={editing.authorName}
                        onChange={(e) => setEditing({ ...editing, authorName: e.target.value })}
                        aria-label="Comment author name"
                        maxLength={80}
                        className="px-2.5 py-1.5 rounded text-sm bg-slate-900 text-slate-200 border border-slate-800"
                      />
                      <input
                        value={editing.authorEmail}
                        onChange={(e) => setEditing({ ...editing, authorEmail: e.target.value })}
                        aria-label="Comment author email"
                        type="email"
                        maxLength={120}
                        className="px-2.5 py-1.5 rounded text-sm bg-slate-900 text-slate-200 border border-slate-800"
                      />
                    </div>
                    <textarea
                      value={editing.content}
                      onChange={(e) => setEditing({ ...editing, content: e.target.value })}
                      aria-label="Comment text"
                      rows={3}
                      maxLength={2000}
                      className="w-full px-2.5 py-1.5 rounded text-sm bg-slate-900 text-slate-200 border border-slate-800"
                    />
                    <div className="flex gap-2">
                      <BusyButton type="button" onClick={() => handleEditSave()} className="px-3 py-1.5 rounded text-xs font-semibold bg-blue-600 text-white">
                        Save
                      </BusyButton>
                      <button type="button" onClick={() => setEditing(null)} className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-800 text-slate-300">
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {replyingTo === c.id && (
                  <div className="space-y-2 pt-2">
                    <textarea
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      aria-label="Reply text"
                      placeholder="Reply as yourself…"
                      rows={3}
                      maxLength={2000}
                      className="w-full px-2.5 py-1.5 rounded text-sm bg-slate-900 text-slate-200 border border-slate-800"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={replyText.trim().length < 2}
                        onClick={() => void handleReply(c.id)}
                        className="px-3 py-1.5 rounded text-xs font-semibold bg-blue-600 text-white disabled:opacity-50"
                      >
                        Post reply
                      </button>
                      <button type="button" onClick={() => { setReplyingTo(null); setReplyText(''); }} className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-800 text-slate-300">
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {c.status !== 'approved' && (
                  <button
                    type="button"
                    onClick={() => void handleModerate(c, 'approved')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 text-xs font-medium"
                  >
                    <Check className="w-3.5 h-3.5" /> Approve
                  </button>
                )}
                {c.status !== 'pending' && (
                  <button
                    type="button"
                    onClick={() => void handleModerate(c, 'pending')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 text-slate-200 hover:bg-slate-700 text-xs font-medium"
                  >
                    Back to waiting
                  </button>
                )}
                {c.status !== 'spam' && (
                  <button
                    type="button"
                    onClick={() => void handleModerate(c, 'spam')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 text-xs font-medium"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" /> Spam
                  </button>
                )}
                {(c.status === 'approved' || c.status === 'pending') && (
                  <button
                    type="button"
                    onClick={() => { setReplyingTo(replyingTo === c.id ? null : c.id); setReplyText(''); }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-blue-500/15 text-blue-300 hover:bg-blue-500/25 text-xs font-medium"
                  >
                    <Reply className="w-3.5 h-3.5" /> Reply
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(editing?.id === c.id ? null : { ...c })}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-slate-800 text-slate-300 hover:bg-slate-700 text-xs font-medium"
                >
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
                <BusyButton
                  type="button"
                  onClick={() => handleDelete(c.id)}
                  className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                  aria-label={`Delete the comment from ${c.authorName}`}
                >
                  <Trash2 className="w-4 h-4" />
                </BusyButton>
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
