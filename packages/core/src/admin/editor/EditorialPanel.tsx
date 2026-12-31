/**
 * @module admin/editor/EditorialPanel.tsx
 * @description Daily-use editor UI for the content-lifecycle APIs (tasks
 * 57/70/71): the advisory edit lock (warn by name on 409, heartbeat inside
 * the server's 90-second TTL, release on close), editorial assignment,
 * review comments, a scheduled change to the live page, and revision
 * compare. The server
 * re-checks every permission; this panel only offers what it can ask for.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, GitCompareArrows, Loader2, MessageSquare, TimerOff, UserCheck } from 'lucide-react';
import { formatSiteDateTime, isoToSiteInput, siteInputToIso, tomorrowSiteInput } from '../../shared/site-date';
import { plainErrorMessage } from '../ui';

/** Renew well inside the server lock TTL (90s in content-lifecycle.ts). */
export const LOCK_HEARTBEAT_MS = 45_000;

export interface LockInfo { displayName: string; mine: boolean }

/** The warning to show, or null when the lock is ours or free. Advisory only: saving still goes through the POST_CONFLICT check. */
export function lockBanner(lock: LockInfo | null): string | null {
  if (!lock || lock.mine) return null;
  return `${lock.displayName} is editing this right now. You can keep typing, but saving may ask you to overwrite their changes.`;
}

type Block = Record<string, unknown>;

/** One readable line for a block: its text, else its alt/caption, else its type. Never raw JSON. */
export function blockPreview(block: Block | undefined): string {
  if (!block) return '';
  const attrs = (block.attrs ?? {}) as Record<string, unknown>;
  const fromContent = Array.isArray(block.content)
    ? block.content.map((c) => (c && typeof c === 'object' ? String((c as Record<string, unknown>).text ?? '') : '')).join('')
    : '';
  const text = String(attrs.text ?? attrs.alt ?? attrs.caption ?? fromContent ?? '').trim();
  const line = text ? (attrs.text || fromContent ? text : `${String(block.type ?? 'block')}: ${text}`) : String(block.type ?? 'block');
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

export interface CompareResult {
  titleChanged: boolean;
  before: { title: string };
  after: { title: string };
  blocks: Array<{ status: string; index: number; before?: Block; after?: Block }>;
  fieldChanges: Array<{ field: string; before: unknown; after: unknown }>;
  changedCount: number;
}

const shown = (v: unknown) => (v === null || v === undefined || v === '' ? '(empty)' : `"${String(v)}"`);

/** Readable change lines for a compare answer; unchanged blocks are left out. */
export function compareLines(result: CompareResult): string[] {
  const lines: string[] = [];
  if (result.titleChanged) lines.push(`Title: ${shown(result.before.title)} → ${shown(result.after.title)}`);
  for (const b of result.blocks) {
    if (b.status === 'changed') lines.push(`Changed: ${shown(blockPreview(b.before))} → ${shown(blockPreview(b.after))}`);
    else if (b.status === 'added') lines.push(`Added: ${shown(blockPreview(b.after))}`);
    else if (b.status === 'removed') lines.push(`Removed: ${shown(blockPreview(b.before))}`);
  }
  for (const f of result.fieldChanges) lines.push(`${f.field}: ${shown(f.before)} → ${shown(f.after)}`);
  return lines;
}


export interface ReviewComment { id: string; body: string; authorName: string; createdAt: string; resolved: boolean }
export interface PostExpiry { at: string; action: 'draft' | 'archived' }

/** Plain-words count of review comments still open. */
export function reviewSummary(comments: ReviewComment[]): string {
  if (comments.length === 0) return 'No review comments yet.';
  const open = comments.filter((c) => !c.resolved).length;
  if (open === 0) return 'All review comments are resolved.';
  return `${open} open review comment${open === 1 ? '' : 's'}.`;
}

/** Plain-words end-date line; the date itself is shown beside it in site time. */
export function expirySummary(expiry: PostExpiry | null): string {
  if (!expiry) return 'No end date: this stays live until someone changes it.';
  return expiry.action === 'archived'
    ? 'At the end date this is archived by itself.'
    : 'At the end date this goes back to draft by itself.';
}

interface Assignment { assigneeId: string; assigneeName: string; note?: string; dueAt?: string | null }
interface ScheduledChange { at: string; title?: string }
interface Candidate { id: string; displayName: string }
export interface ReviewCommentItem {
  id: string; authorName: string; body: string; resolved: boolean; createdAt: string;
}

/** How many review comments still need attention. */
export function openReviewCount(items: ReviewCommentItem[]): number {
  return items.filter((c) => !c.resolved).length;
}

const INPUT = 'w-full px-3 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs';
const BUTTON = 'px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 disabled:opacity-50';

export interface EditorialCurrent {
  title: string; excerpt: string; seoTitle: string; seoDescription: string;
  contentBlocks: Array<Record<string, unknown>>;
}

export function EditorialPanel({ postTypeSlug, postId, timezone, current }: {
  postTypeSlug: string; postId: string; timezone?: string | null; current: EditorialCurrent;
}) {
  const base = `/api/v1/content/${encodeURIComponent(postTypeSlug)}/${encodeURIComponent(postId)}`;
  const [lock, setLock] = useState<LockInfo | null>(null);
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [assigneeId, setAssigneeId] = useState('');
  const [note, setNote] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [planned, setPlanned] = useState<ScheduledChange | null>(null);
  const [reviewComments, setReviewComments] = useState<ReviewCommentItem[]>([]);
  const [reviewDraft, setReviewDraft] = useState('');
  const [scheduleAt, setScheduleAt] = useState(() => tomorrowSiteInput(timezone));
  const [message, setMessage] = useState<string | null>(null);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [expiry, setExpiry] = useState<PostExpiry | null>(null);
  const [expiryAt, setExpiryAt] = useState('');
  const [expiryAction, setExpiryAction] = useState<'draft' | 'archived'>('draft');
  const [busy, setBusy] = useState(false);
  const currentRef = useRef(current);
  currentRef.current = current;

  // Edit lock: take it on open, renew on a heartbeat, release on close.
  // A 409 names the holder; we warn and keep editing (advisory lock).
  useEffect(() => {
    let stopped = false;
    const take = async () => {
      try {
        const res = await fetch(`${base}/lock`, { method: 'POST' });
        const json = (await res.json().catch(() => null)) as { data?: { lock?: LockInfo } } | null;
        if (!stopped && json?.data?.lock) setLock(json.data.lock);
      } catch { /* offline: the save conflict check still protects the post */ }
    };
    void take();
    const timer = setInterval(() => void take(), LOCK_HEARTBEAT_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      void fetch(`${base}/lock`, { method: 'DELETE', keepalive: true }).catch(() => undefined);
    };
  }, [base]);

  const load = useCallback(async () => {
    const [a, c, s, r, ex] = await Promise.all([
      fetch(`${base}/assignment`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/assignment/candidates`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/scheduled-change`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/review-comments`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/expiry`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]) as Array<{ data?: Record<string, unknown> } | null>;
    setComments(((r?.data?.items ?? []) as ReviewComment[]));
    const foundExpiry = (ex?.data?.expiry ?? null) as PostExpiry | null;
    setExpiry(foundExpiry);
    if (foundExpiry) { setExpiryAt(isoToSiteInput(foundExpiry.at, timezone)); setExpiryAction(foundExpiry.action); }
    const found = (a?.data?.assignment ?? null) as Assignment | null;
    setAssignment(found);
    if (found) { setAssigneeId(found.assigneeId); setNote(found.note ?? ''); setDueAt(isoToSiteInput(found.dueAt, timezone)); }
    setCandidates(((c?.data?.items ?? []) as Candidate[]));
    setPlanned((s?.data?.scheduledChange ?? null) as ScheduledChange | null);
    setReviewComments(((r?.data?.items ?? []) as ReviewCommentItem[]));
  }, [base, timezone]);

  useEffect(() => { void load(); }, [load]);

  const act = async (run: () => Promise<Response>, done: string | ((json: { data?: Record<string, unknown> } | null) => string)) => {
    setBusy(true); setMessage(null);
    try {
      const res = await run();
      const json = (await res.json().catch(() => null)) as { error?: { message?: string }; data?: Record<string, unknown> } | null;
      if (!res.ok) throw new Error(json?.error?.message ?? 'That did not work. Try again.');
      setMessage(typeof done === 'function' ? done(json) : done);
      await load();
      return true;
    } catch (err) {
      setMessage(plainErrorMessage(err, 'That did not work. Try again.'));
      return false;
    } finally { setBusy(false); }
  };

  const banner = lockBanner(lock);
  return (
    <div className="space-y-5">
      {banner && (
        <div role="alert" className="p-3.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm">
          {banner}
        </div>
      )}

      <div className="rounded-3xl glass p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <UserCheck className="w-4 h-4 text-blue-400" aria-hidden="true" /> Assignment
        </h2>
        {assignment ? (
          <p className="text-xs text-slate-300">
            Assigned to <strong className="text-slate-100">{assignment.assigneeName}</strong>
            {assignment.dueAt ? <> · due {formatSiteDateTime(assignment.dueAt, { timezone })}</> : null}
            {assignment.note ? <> · {assignment.note}</> : null}
            {assignment.dueAt && Date.parse(assignment.dueAt) < Date.now() ? (
              <span className="ml-2 rounded-full bg-red-500/20 px-2 py-0.5 font-semibold text-red-200">Overdue</span>
            ) : assignment.dueAt && Date.parse(assignment.dueAt) - Date.now() < 24 * 60 * 60 * 1000 ? (
              <span className="ml-2 rounded-full bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-200">Due within a day</span>
            ) : null}
          </p>
        ) : (
          <p className="text-xs text-slate-400">Nobody is assigned to this yet.</p>
        )}
        <div>
          <label htmlFor="editorial-assignee" className="block text-xs font-medium text-slate-300 mb-1">Assign to</label>
          <select id="editorial-assignee" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={INPUT}>
            <option value="">Choose a person…</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="editorial-note" className="block text-xs font-medium text-slate-300 mb-1">Note (optional)</label>
          <input id="editorial-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className={INPUT} placeholder="Please check the intro" />
        </div>
        <div>
          <label htmlFor="editorial-due" className="block text-xs font-medium text-slate-300 mb-1">
            Due (site time zone{timezone ? `: ${timezone}` : ''}, optional)
          </label>
          <input id="editorial-due" type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className={INPUT} />
          <p className="mt-1 text-[11px] text-slate-500">The assignee gets one reminder email when the due time is within a day.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !assigneeId} className={BUTTON}
            onClick={() => void act(() => fetch(`${base}/assignment`, {
              method: 'PUT', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ assigneeId, note: note.trim() || undefined, dueAt: dueAt ? siteInputToIso(dueAt, timezone) : null }),
            }), (json) => json?.data?.notification === 'queued'
              ? 'Assignment saved. They have been emailed.'
              : json?.data?.notification === 'not-configured'
                ? 'Assignment saved. No email was sent (email is not set up on this site).'
                : 'Assignment saved.')}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : 'Assign'}
          </button>
          {assignment && (
            <button type="button" disabled={busy} className={BUTTON}
              onClick={() => void act(() => fetch(`${base}/assignment`, { method: 'DELETE' }), 'Assignment cleared.')}>
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="rounded-3xl glass p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-blue-400" aria-hidden="true" /> Review comments
          {openReviewCount(reviewComments) > 0 && (
            <span className="text-xs font-normal text-amber-200">{openReviewCount(reviewComments)} open</span>
          )}
        </h2>
        {reviewComments.length === 0 ? (
          <p className="text-xs text-slate-400">No review comments yet. They are notes for the team and never show on the public site.</p>
        ) : (
          <ul className="space-y-2">
            {reviewComments.map((comment) => (
              <li key={comment.id} className={`rounded bg-slate-950/60 border border-slate-800 px-2.5 py-2 ${comment.resolved ? 'opacity-60' : ''}`}>
                <p className="text-xs text-slate-200 whitespace-pre-wrap">{comment.body}</p>
                <p className="text-[11px] text-slate-400 mt-1">
                  {comment.authorName} · {formatSiteDateTime(comment.createdAt, { timezone })}
                  {comment.resolved ? ' · resolved' : ''}
                </p>
                <div className="flex gap-2 mt-1.5">
                  <button type="button" disabled={busy} className={BUTTON}
                    onClick={() => void act(() => fetch(`${base}/review-comments/${encodeURIComponent(comment.id)}`, {
                      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ resolved: !comment.resolved }),
                    }), comment.resolved ? 'Review comment reopened.' : 'Review comment resolved.')}>
                    {comment.resolved ? 'Reopen' : 'Resolve'}
                  </button>
                  <button type="button" disabled={busy} className={BUTTON}
                    onClick={() => void act(() => fetch(`${base}/review-comments/${encodeURIComponent(comment.id)}`, { method: 'DELETE' }), 'Review comment deleted.')}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div>
          <label htmlFor="editorial-review-comment" className="block text-xs font-medium text-slate-300 mb-1">Add a review comment</label>
          <textarea id="editorial-review-comment" value={reviewDraft} maxLength={2000} rows={3}
            onChange={(e) => setReviewDraft(e.target.value)} className={INPUT}
            placeholder="Please check the intro before this goes live" />
        </div>
        <button type="button" disabled={busy || !reviewDraft.trim()} className={BUTTON}
          onClick={() => {
            const body = reviewDraft.trim();
            void act(() => fetch(`${base}/review-comments`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ body }),
            }), 'Review comment added.').then((ok) => { if (ok) setReviewDraft(''); });
          }}>
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : 'Add comment'}
        </button>
      </div>

      <div className="rounded-3xl glass p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-blue-400" aria-hidden="true" /> Scheduled change
        </h2>
        {planned ? (
          <p className="text-xs text-slate-300">
            Planned for <strong className="text-slate-100">{formatSiteDateTime(planned.at, { timezone })}</strong>
            {planned.title ? <> · new title “{planned.title}”</> : null}. The live page changes by itself then.
          </p>
        ) : (
          <p className="text-xs text-slate-400">
            Plan a new version of this page to go live later, using the text now in the editor. The live page stays as it is until then.
          </p>
        )}
        <div>
          <label htmlFor="editorial-schedule-at" className="block text-xs font-medium text-slate-300 mb-1">
            Change at (site time zone{timezone ? `: ${timezone}` : ''})
          </label>
          <input id="editorial-schedule-at" type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className={INPUT} />
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !scheduleAt} className={BUTTON}
            onClick={() => {
              const at = siteInputToIso(scheduleAt, timezone);
              if (!at || Date.parse(at) <= Date.now()) { setMessage('Choose a date and time in the future.'); return; }
              const now = currentRef.current;
              void act(() => fetch(`${base}/scheduled-change`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  at, title: now.title.trim() || undefined,
                  excerpt: now.excerpt.trim() || null,
                  seoTitle: now.seoTitle.trim() || null,
                  seoDescription: now.seoDescription.trim() || null,
                  contentBlocks: now.contentBlocks,
                }),
              }), 'Scheduled change planned.');
            }}>
            {planned ? 'Replace plan' : 'Plan this change'}
          </button>
          {planned && (
            <button type="button" disabled={busy} className={BUTTON}
              onClick={() => void act(() => fetch(`${base}/scheduled-change`, { method: 'DELETE' }), 'Scheduled change cancelled.')}>
              Cancel plan
            </button>
          )}
        </div>
        {message && <p role="status" className="text-xs text-slate-300">{message}</p>}
      </div>

      <div className="rounded-3xl glass p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-blue-400" aria-hidden="true" /> Review comments
        </h2>
        <p className="text-xs text-slate-400">{reviewSummary(comments)} Only people who can edit this see them; visitors never do.</p>
        {comments.length > 0 && (
          <ul className="space-y-2">
            {comments.map((c) => (
              <li key={c.id} className="rounded bg-slate-950/60 border border-slate-800 px-2.5 py-2 text-xs">
                <p className={c.resolved ? 'text-slate-500 line-through' : 'text-slate-200'}>{c.body}</p>
                <p className="text-[11px] text-slate-400 mt-1">
                  {c.authorName} · {formatSiteDateTime(c.createdAt, { timezone })}
                  {' · '}
                  <button type="button" disabled={busy} className="underline"
                    onClick={() => void act(() => fetch(`${base}/review-comments/${encodeURIComponent(c.id)}`, {
                      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ resolved: !c.resolved }),
                    }), c.resolved ? 'Review comment reopened.' : 'Review comment resolved.')}>
                    {c.resolved ? 'Reopen' : 'Resolve'}
                  </button>
                </p>
              </li>
            ))}
          </ul>
        )}
        <div>
          <label htmlFor="editorial-review-comment" className="block text-xs font-medium text-slate-300 mb-1">Add a review comment</label>
          <textarea id="editorial-review-comment" rows={2} maxLength={2000} value={commentBody}
            onChange={(e) => setCommentBody(e.target.value)} className={INPUT}
            placeholder="Please check the second paragraph" />
        </div>
        <button type="button" disabled={busy || !commentBody.trim()} className={BUTTON}
          onClick={() => void act(async () => {
            const res = await fetch(`${base}/review-comments`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ body: commentBody.trim() }),
            });
            if (res.ok) setCommentBody('');
            return res;
          }, 'Review comment added.')}>
          Add comment
        </button>
      </div>

      <div className="rounded-3xl glass p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <TimerOff className="w-4 h-4 text-blue-400" aria-hidden="true" /> End date
        </h2>
        <p className="text-xs text-slate-300">
          {expirySummary(expiry)}
          {expiry ? <> Ends <strong className="text-slate-100">{formatSiteDateTime(expiry.at, { timezone })}</strong>.</> : null}
        </p>
        <div>
          <label htmlFor="editorial-expiry-at" className="block text-xs font-medium text-slate-300 mb-1">
            End at (site time zone{timezone ? `: ${timezone}` : ''})
          </label>
          <input id="editorial-expiry-at" type="datetime-local" value={expiryAt} onChange={(e) => setExpiryAt(e.target.value)} className={INPUT} />
        </div>
        <div>
          <label htmlFor="editorial-expiry-action" className="block text-xs font-medium text-slate-300 mb-1">Then it becomes</label>
          <select id="editorial-expiry-action" value={expiryAction}
            onChange={(e) => setExpiryAction(e.target.value === 'archived' ? 'archived' : 'draft')} className={INPUT}>
            <option value="draft">Draft (hidden, can be published again)</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !expiryAt} className={BUTTON}
            onClick={() => {
              const at = siteInputToIso(expiryAt, timezone);
              if (!at || Date.parse(at) <= Date.now()) { setMessage('Choose an end date in the future.'); return; }
              void act(() => fetch(`${base}/expiry`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ at, action: expiryAction }),
              }), 'End date saved.');
            }}>
            {expiry ? 'Change end date' : 'Set end date'}
          </button>
          {expiry && (
            <button type="button" disabled={busy} className={BUTTON}
              onClick={() => void act(() => fetch(`${base}/expiry`, { method: 'DELETE' }), 'End date removed.')}>
              Remove end date
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function RevisionCompare({ postTypeSlug, postId, revisions, formatDate }: {
  postTypeSlug: string; postId: string;
  revisions: Array<{ id: string; title: string; createdAt: string }>;
  formatDate: (iso: string) => string;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('current');
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (revisions.length === 0) return null;
  const older = from || revisions[0]!.id;

  const compare = async () => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(
        `/api/v1/content/${encodeURIComponent(postTypeSlug)}/${encodeURIComponent(postId)}/revisions/${encodeURIComponent(older)}/compare/${encodeURIComponent(to)}`,
      );
      const json = (await res.json().catch(() => null)) as { data?: CompareResult; error?: { message?: string } } | null;
      if (!res.ok || !json?.data) throw new Error(json?.error?.message ?? 'Could not compare those versions.');
      setLines(compareLines(json.data));
    } catch (err) {
      setLines(null);
      setError(plainErrorMessage(err, 'Could not compare those versions.'));
    } finally { setBusy(false); }
  };

  const options = (includeCurrent: boolean) => (
    <>
      {includeCurrent && <option value="current">Current version</option>}
      {revisions.map((r) => <option key={r.id} value={r.id}>{formatDate(r.createdAt)} — {r.title}</option>)}
    </>
  );

  return (
    <div className="space-y-2 border-t border-slate-800 pt-3">
      <h3 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
        <GitCompareArrows className="w-3.5 h-3.5 text-blue-400" aria-hidden="true" /> Compare versions
      </h3>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="revision-compare-from" className="block text-[11px] text-slate-400 mb-1">Older</label>
          <select id="revision-compare-from" value={older} onChange={(e) => setFrom(e.target.value)} className={INPUT}>{options(false)}</select>
        </div>
        <div>
          <label htmlFor="revision-compare-to" className="block text-[11px] text-slate-400 mb-1">Newer</label>
          <select id="revision-compare-to" value={to} onChange={(e) => setTo(e.target.value)} className={INPUT}>{options(true)}</select>
        </div>
      </div>
      <button type="button" disabled={busy || older === to} className={BUTTON} onClick={() => void compare()}>
        {busy ? 'Comparing…' : 'Compare'}
      </button>
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      {lines && (lines.length === 0
        ? <p role="status" className="text-xs text-slate-400">No differences between those versions.</p>
        : (
          <ul className="space-y-1 text-xs text-slate-300">
            {lines.map((line, i) => <li key={i} className="rounded bg-slate-950/60 border border-slate-800 px-2 py-1.5">{line}</li>)}
          </ul>
        ))}
    </div>
  );
}
