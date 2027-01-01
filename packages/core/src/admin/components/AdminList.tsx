import type { ReactNode } from 'react';
import { BusyButton } from './BusyButton';

/**
 * The shared admin list contract (task 54): every admin list offers the same
 * page sizes, sortable headers that announce their state, a bulk bar with a
 * confirm step owned by the caller, and a result summary that names why each
 * failed item failed. Lists keep their own filters; this file owns the parts
 * that must not drift between screens.
 */

export const ADMIN_PAGE_SIZES = [20, 50, 100] as const;
export type AdminPageSize = (typeof ADMIN_PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: AdminPageSize = 50;
/** Server bulk endpoints accept at most this many ids in one call. */
export const BULK_ID_CAP = 200;

/** A page size from the address or a select; anything else falls back to the default. */
export function parsePageSize(value: string | number | null | undefined): AdminPageSize {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return (ADMIN_PAGE_SIZES as readonly number[]).includes(n) ? (n as AdminPageSize) : DEFAULT_PAGE_SIZE;
}

export type SortDirection = 'asc' | 'desc';

/** Clicking a new column starts ascending, a second click flips it, a third goes back to `reset` (the list's own order). */
export function nextSort<T extends string>(
  current: { field: T; direction: SortDirection },
  field: T,
  reset?: { field: T; direction: SortDirection },
): { field: T; direction: SortDirection } {
  if (reset && current.field === field && current.direction === 'desc') return reset;
  return current.field === field
    ? { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
    : { field, direction: 'asc' };
}

export interface BulkItemResult {
  id: string;
  ok: boolean;
  error?: string;
}

/**
 * "3 done, 2 failed (Not found. ×2)" — every distinct failure reason is named
 * with its count, never just the first one.
 */
export function bulkResultSummary(results: BulkItemResult[]): string {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) return `${ok} done.`;
  const reasons = new Map<string, number>();
  for (const r of failed) {
    const reason = r.error?.trim() || 'Failed.';
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const detail = [...reasons.entries()]
    .map(([reason, count]) => (count > 1 ? `${reason} ×${count}` : reason))
    .join('; ');
  return `${ok} done, ${failed.length} failed (${detail}).`;
}

/** True when every row on the page is selected and more rows match the filter. */
export function canSelectAllMatching(selected: string[], pageIds: string[], total: number): boolean {
  return pageIds.length > 0 && total > pageIds.length && pageIds.every((id) => selected.includes(id))
    && selected.length < Math.min(total, BULK_ID_CAP);
}

export function PageSizeSelect({ value, onChange, label = 'Items per page' }: {
  value: AdminPageSize;
  onChange: (size: AdminPageSize) => void;
  label?: string;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(parsePageSize(e.target.value))}
      className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
    >
      {ADMIN_PAGE_SIZES.map((size) => (
        <option key={size} value={size}>{size} per page</option>
      ))}
    </select>
  );
}

/** The title of a column (or of a list without a table) that sorts by itself when pressed. */
export function SortButton<T extends string>({ field, label, sort, onSort }: {
  field: T;
  label: string;
  sort: { field: T; direction: SortDirection };
  onSort: (field: T) => void;
}) {
  const active = sort.field === field;
  return (
    <button
      type="button"
      onClick={() => onSort(field)}
      aria-label={`Sort by ${label}${active ? `, currently ${sort.direction === 'asc' ? 'ascending' : 'descending'}` : ''}`}
      className="inline-flex min-h-6 items-center gap-1 hover:text-slate-100"
    >
      {label}
      <span aria-hidden="true">{active ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
    </button>
  );
}

/** A sortable table header: aria-sort on the cell, a real button inside it. */
export function SortableHeader<T extends string>({ field, label, sort, onSort, className = '' }: {
  field: T;
  label: string;
  sort: { field: T; direction: SortDirection };
  onSort: (field: T) => void;
  className?: string;
}) {
  const active = sort.field === field;
  return (
    <th
      className={`px-2.5 sm:px-5 py-3.5 ${className}`}
      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <SortButton field={field} label={label} sort={sort} onSort={onSort} />
    </th>
  );
}

export interface BulkActionOption {
  value: string;
  label: string;
}

/**
 * The bulk bar shown while rows are selected. The caller owns the confirm
 * dialog and the request; this only collects the chosen action.
 */
export function BulkBar({ selectedCount, total, actions, action, onAction, onApply, onClear, onSelectAllMatching, children }: {
  selectedCount: number;
  total: number;
  actions: BulkActionOption[];
  action: string;
  onAction: (value: string) => void;
  onApply: () => unknown;
  onClear: () => void;
  /** Offered only when the whole page is selected and more rows match. */
  onSelectAllMatching?: () => void;
  children?: ReactNode;
}) {
  if (selectedCount === 0 || actions.length === 0) return null;
  const matching = Math.min(total, BULK_ID_CAP);
  // Nothing is preselected, and an action the selection no longer allows is dropped.
  const chosen = actions.some((a) => a.value === action) ? action : '';
  return (
    <div className="flex flex-wrap items-center gap-3 p-3.5 rounded border border-slate-800 bg-slate-900 text-sm text-slate-200">
      <span>{selectedCount} selected</span>
      {onSelectAllMatching && selectedCount < matching && (
        <button type="button" onClick={onSelectAllMatching} className="underline text-slate-300">
          {total > BULK_ID_CAP ? `Select the first ${BULK_ID_CAP} of ${total} matching (most at a time)` : `Select all ${total} matching`}
        </button>
      )}
      <select
        aria-label="Bulk action"
        value={chosen}
        onChange={(e) => onAction(e.target.value)}
        className="px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-200 text-sm"
      >
        <option value="">Choose an action…</option>
        {actions.map((a) => (
          <option key={a.value} value={a.value}>{a.label}</option>
        ))}
      </select>
      {children}
      <BusyButton onClick={onApply} disabled={!chosen} className="px-3 py-1.5 rounded bg-slate-100 text-slate-900 font-semibold disabled:opacity-50">
        Apply
      </BusyButton>
      <button type="button" onClick={onClear} className="underline text-slate-400">
        Clear selection
      </button>
    </div>
  );
}

export function BulkResultNotice({ result }: { result: string | null }) {
  if (!result) return null;
  return (
    <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
      {result}
    </div>
  );
}

/** Words typed in a search box, all of them anywhere in the given texts, in any order. */
export function matchesSearch(query: string, ...texts: Array<string | null | undefined>): boolean {
  const haystack = texts.filter(Boolean).join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

/** The search box of a list that is already loaded in full. */
export function ListSearch({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full sm:max-w-xs px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
    />
  );
}

/** Shown when the list has items, but none of them match. */
export function NoMatches({ onClear }: { onClear: () => void }) {
  return (
    <div role="status" className="rounded-3xl glass p-8 text-center text-sm text-slate-300">
      Nothing matches your search.{' '}
      <button type="button" onClick={onClear} className="underline font-semibold">Clear search</button>
    </div>
  );
}
