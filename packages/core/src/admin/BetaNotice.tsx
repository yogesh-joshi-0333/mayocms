import { useState } from 'react';
import { FlaskConical, X } from 'lucide-react';

const KEY = 'mayo.betaNoticeDismissed';

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * "Beta, still in development" notice for the admin dashboard and the setup wizard.
 * `dismissible` hides it for this browser (the setup wizard always shows it).
 */
export function BetaNotice({ dismissible = false }: { dismissible?: boolean }) {
  const [hidden, setHidden] = useState(() => dismissible && readDismissed());
  if (hidden) return null;
  return (
    <div role="note" className="flex items-start gap-3 rounded-3xl glass border border-amber-500/40 px-4 py-3 text-sm text-slate-100">
      <FlaskConical className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" aria-hidden="true" />
      <div className="flex-1">
        <strong className="font-semibold">Mayo is in beta.</strong> It is still in development: features can change and there may be bugs.
        Keep backups and don't rely on it for important sites yet.{' '}
        <a href="https://github.com/yogesh-joshi-0333/mayocms/issues" target="_blank" rel="noreferrer" className="underline font-medium">
          Report an issue
        </a>
      </div>
      {dismissible && (
        <button
          type="button"
          onClick={() => {
            try {
              window.localStorage.setItem(KEY, '1');
            } catch {
              // storage blocked: hide for this page view only
            }
            setHidden(true);
          }}
          className="p-1 rounded text-slate-400 hover:text-slate-100"
          aria-label="Hide the beta notice"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
