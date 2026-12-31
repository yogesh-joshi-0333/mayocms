import type { ReactNode } from 'react';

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

/** Clicking the active column flips it; clicking a new column starts ascending. */
export function nextSort<T extends string>(
  current: { field: T; direction: SortDirection },
  field: T,
): { field: T; direction: SortDirection } {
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
      className={`px-5 py-3.5 ${className}`}
      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(field)}
        aria-label={`Sort by ${label}${active ? `, currently ${sort.direction === 'asc' ? 'ascending' : 'descending'}` : ''}`}
        className="inline-flex items-center gap-1 hover:text-slate-100"
      >
        {label}
        <span aria-hidden="true">{active ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
      </button>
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
  onApply: () => void;
  onClear: () => void;
  /** Offered only when the whole page is selected and more rows match. */
  onSelectAllMatching?: () => void;
  children?: ReactNode;
}) {
  if (selectedCount === 0 || actions.length === 0) return null;
  const matching = Math.min(total, BULK_ID_CAP);
  return (
    <div className="flex flex-wrap items-center gap-3 p-3.5 rounded border border-slate-800 bg-slate-900 text-sm text-slate-200">
      <span>{selectedCount} selected</span>
      {onSelectAllMatching && selectedCount < matching && (
        <button type="button" onClick={onSelectAllMatching} className="underline text-slate-300">
          Select all {matching} matching{total > BULK_ID_CAP ? ` (first ${BULK_ID_CAP}; bulk limit)` : ''}
        </button>
      )}
      <select
        aria-label="Bulk action"
        value={action || actions[0]!.value}
        onChange={(e) => onAction(e.target.value)}
        className="px-3 py-1.5 rounded bg-slate-950 border border-slate-800 text-slate-200 text-sm"
      >
        {actions.map((a) => (
          <option key={a.value} value={a.value}>{a.label}</option>
        ))}
      </select>
      {children}
      <button type="button" onClick={onApply} className="px-3 py-1.5 rounded bg-slate-100 text-slate-900 font-semibold">
        Apply
      </button>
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
