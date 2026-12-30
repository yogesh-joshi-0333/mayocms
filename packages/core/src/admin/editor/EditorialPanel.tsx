/**
 * @module admin/editor/EditorialPanel.tsx
 * @description Daily-use editor UI for the content-lifecycle APIs (tasks
 * 57/70/71): the advisory edit lock (warn by name on 409, heartbeat inside
 * the server's 90-second TTL, release on close), editorial assignment,
 * a scheduled change to the live page, and revision compare. The server
 * re-checks every permission; this panel only offers what it can ask for.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, GitCompareArrows, Loader2, UserCheck } from 'lucide-react';
import { formatSiteDateTime, isoToSiteInput, siteInputToIso, tomorrowSiteInput } from '../../shared/site-date';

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

interface Assignment { assigneeId: string; assigneeName: string; note?: string; dueAt?: string | null }
interface ScheduledChange { at: string; title?: string }
interface Candidate { id: string; displayName: string }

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
  const [scheduleAt, setScheduleAt] = useState(() => tomorrowSiteInput(timezone));
  const [message, setMessage] = useState<string | null>(null);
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
    const [a, c, s] = await Promise.all([
      fetch(`${base}/assignment`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/assignment/candidates`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${base}/scheduled-change`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]) as Array<{ data?: Record<string, unknown> } | null>;
    const found = (a?.data?.assignment ?? null) as Assignment | null;
    setAssignment(found);
    if (found) { setAssigneeId(found.assigneeId); setNote(found.note ?? ''); setDueAt(isoToSiteInput(found.dueAt, timezone)); }
    setCandidates(((c?.data?.items ?? []) as Candidate[]));
    setPlanned((s?.data?.scheduledChange ?? null) as ScheduledChange | null);
  }, [base, timezone]);

  useEffect(() => { void load(); }, [load]);

  const act = async (run: () => Promise<Response>, done: string) => {
    setBusy(true); setMessage(null);
    try {
      const res = await run();
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!res.ok) throw new Error(json?.error?.message ?? 'That did not work. Try again.');
      setMessage(done);
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'That did not work. Try again.');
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
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !assigneeId} className={BUTTON}
            onClick={() => void act(() => fetch(`${base}/assignment`, {
              method: 'PUT', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ assigneeId, note: note.trim() || undefined, dueAt: dueAt ? siteInputToIso(dueAt, timezone) : null }),
            }), 'Assignment saved.')}>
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
      setError(err instanceof Error ? err.message : 'Could not compare those versions.');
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
