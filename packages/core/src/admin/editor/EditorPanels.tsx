import { useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Search, TriangleAlert } from 'lucide-react';
import { groupInserterItems, type InserterItem, type MissingAlt } from './editor-a11y';
import { adminDateTime } from '../admin-dates';

/**
 * The editor's side panels: the block inserter (categories and search), the List View outline
 * (jump to a block, reorder by dragging or with the keyboard), and the pre-publish list of
 * images missing a description. Plain props in, callbacks out, so they can be rendered in tests.
 */

export function InserterPanel({
  items,
  onPick,
  onClose,
}: {
  items: InserterItem[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const groups = groupInserterItems(items, query);
  return (
    <div role="region" aria-label="Add a block" className="border-b border-slate-800 bg-slate-900 px-3 py-3 space-y-3">
      <div className="flex items-center gap-2">
        <label htmlFor="editor-inserter-search" className="text-xs font-medium text-slate-300">
          Add a block
        </label>
        <div className="relative flex-1 max-w-xs">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            id="editor-inserter-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
            placeholder="Search blocks, e.g. photo"
            className="w-full rounded bg-slate-950 border border-slate-700 pl-7 pr-2 py-1.5 text-xs text-slate-100"
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          className="px-2 py-1 rounded text-xs text-slate-300 hover:text-slate-50 hover:bg-slate-800"
        >
          Close
        </button>
      </div>
      {groups.length === 0 ? (
        <p role="status" className="text-xs text-slate-400">
          No block matches “{query}”.
        </p>
      ) : (
        groups.map((group) => (
          <div key={group.category}>
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">{group.category}</h3>
            <div className="flex flex-wrap gap-1.5">
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onPick(item.id)}
                  className="px-2.5 py-1.5 rounded-md border border-slate-700 text-xs text-slate-200 hover:bg-slate-800"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

export function ListViewPanel({
  outline,
  onJump,
  onMove,
}: {
  outline: Array<{ index: number; type: string; label: string }>;
  onJump: (index: number) => void;
  onMove: (from: number, to: number) => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  return (
    <div role="region" aria-label="List view" className="border-b border-slate-800 bg-slate-900 px-3 py-3">
      <h3 className="text-xs font-medium text-slate-300 mb-1">List view</h3>
      <p className="text-[11px] text-slate-400 mb-2">
        Every block in order. Drag a block to move it, or use its Move up and Move down buttons.
      </p>
      {outline.length === 0 ? (
        <p className="text-xs text-slate-400">No blocks yet.</p>
      ) : (
        <ol className="space-y-1 max-h-64 overflow-y-auto">
          {outline.map((entry) => (
            <li
              key={entry.index}
              draggable
              onDragStart={() => setDragIndex(entry.index)}
              onDragEnd={() => setDragIndex(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null && dragIndex !== entry.index) onMove(dragIndex, entry.index);
                setDragIndex(null);
              }}
              className={`flex items-center gap-1 rounded border px-1.5 py-1 ${
                dragIndex === entry.index ? 'border-blue-500 bg-slate-800' : 'border-slate-800 bg-slate-950/60'
              }`}
            >
              <GripVertical className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              <button
                type="button"
                onClick={() => onJump(entry.index)}
                aria-label={`Go to block ${entry.index + 1}: ${entry.label}`}
                className="flex-1 min-w-0 text-left text-xs text-slate-200 truncate hover:text-slate-50"
              >
                {entry.index + 1}. {entry.label}
              </button>
              <button
                type="button"
                disabled={entry.index === 0}
                onClick={() => onMove(entry.index, entry.index - 1)}
                aria-label={`Move block ${entry.index + 1} up`}
                className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              >
                <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={entry.index === outline.length - 1}
                onClick={() => onMove(entry.index, entry.index + 1)}
                aria-label={`Move block ${entry.index + 1} down`}
                className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              >
                <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function MissingAltPanel({
  missing,
  blocking,
  onJump,
}: {
  missing: MissingAlt[];
  blocking: boolean;
  onJump: (blockIndex: number) => void;
}) {
  if (missing.length === 0) return null;
  return (
    <div
      role={blocking ? 'alert' : 'status'}
      className="rounded-3xl glass p-5 space-y-2 border border-amber-500/40"
    >
      <h2 className="text-sm font-semibold text-amber-200 flex items-center gap-2">
        <TriangleAlert className="w-4 h-4" aria-hidden="true" />
        {missing.length === 1 ? '1 image has no description' : `${missing.length} images have no description`}
      </h2>
      <p className="text-xs text-slate-300">
        {blocking
          ? 'This site requires a description for every image, so publishing is blocked until each one below is described or marked decorative.'
          : 'People using a screen reader will not know what these images show. You can still publish, but describing them first is better. Mark an image decorative if it is only there to look nice.'}
      </p>
      <ul className="space-y-1">
        {missing.map((item, i) => (
          <li key={`${item.blockIndex}-${item.kind}-${i}`}>
            <button
              type="button"
              onClick={() => onJump(item.blockIndex)}
              className="text-xs text-amber-200 underline hover:text-amber-100"
            >
              {item.label} — go to it
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface ScheduleFailure {
  attempts: number;
  error: string;
  nextAttemptAt: string | null;
  needsAttention: boolean;
}

/**
 * Why a scheduled post did not publish (task 60): the failure the scheduler recorded,
 * shown where the author works instead of only in the API, with a way to retry now.
 */
export function ScheduleFailurePanel({
  failure,
  onRetry,
}: {
  failure: ScheduleFailure | null;
  onRetry: () => void;
}) {
  if (!failure) return null;
  return (
    <div role="alert" className="rounded-3xl glass p-5 space-y-2 border border-red-500/40">
      <h2 className="text-sm font-semibold text-red-200 flex items-center gap-2">
        <TriangleAlert className="w-4 h-4" aria-hidden="true" />
        This scheduled post did not publish
      </h2>
      <p className="text-xs text-slate-300">
        {failure.attempts === 1 ? '1 try' : `${failure.attempts} tries`} so far. Last error: {failure.error}
      </p>
      <p className="text-xs text-slate-300">
        {failure.needsAttention || !failure.nextAttemptAt
          ? 'It will not try again on its own. Fix the cause, then try again.'
          : `It will try again on its own at ${adminDateTime(failure.nextAttemptAt)}.`}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="text-xs text-red-200 underline hover:text-red-100"
      >
        Try again now
      </button>
    </div>
  );
}
