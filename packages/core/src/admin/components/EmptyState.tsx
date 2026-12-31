/** One shared empty list: says what the list is for and offers the first action. */
export function EmptyState({
  title,
  purpose,
  actionLabel,
  onAction,
}: {
  title: string;
  purpose: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div data-empty-state className="rounded-3xl glass p-10 text-center">
      <p className="text-slate-300 font-medium">{title}</p>
      <p className="text-xs text-slate-400 mt-1">{purpose}</p>
      {actionLabel && onAction && (
        <button type="button" onClick={onAction} className="mt-4 px-4 py-2 rounded-lg bg-slate-100 text-slate-900 text-sm font-semibold">
          {actionLabel}
        </button>
      )}
    </div>
  );
}

/**
 * A list that could not be loaded (QA U41): never shown as "nothing here yet".
 * Says the content is safe and offers a retry; `detail` is the plain reason, when known.
 */
export function LoadErrorState({ what, detail, onRetry }: { what: string; detail?: string | null; onRetry: () => void }) {
  return (
    <div data-load-error role="alert" className="rounded-3xl glass p-10 text-center">
      <p className="text-slate-200 font-medium">Mayo could not load your {what}.</p>
      <p className="text-xs text-slate-400 mt-1">Nothing is deleted — this screen just could not reach the server.</p>
      {detail && <p className="text-xs text-red-300 mt-2">{detail}</p>}
      <button type="button" onClick={onRetry} className="mt-4 px-4 py-2 rounded-lg bg-slate-100 text-slate-900 text-sm font-semibold">
        Try again
      </button>
    </div>
  );
}
