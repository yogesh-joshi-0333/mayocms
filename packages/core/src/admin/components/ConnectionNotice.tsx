import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { plainErrorMessage } from '../ui';

/** The words for a request that never got a usable answer; null for any other error, which is a bug to see in the console. */
export function connectionMessage(reason: unknown): string | null {
  const message = plainErrorMessage(reason, '');
  if (message.startsWith('Mayo could not be reached')) return message;
  // An answer that is not JSON: usually a proxy's error page.
  return reason instanceof SyntaxError && message === '' ? 'The server gave an answer Mayo does not understand. Try again in a moment.' : null;
}

/** One notice for every action that has no message of its own when the connection drops, so no click ends in silence. */
export function ConnectionNotice() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const failed = (event: PromiseRejectionEvent) => {
      const message = connectionMessage(event.reason);
      if (message) setText(message);
    };
    const back = () => setText(null);
    window.addEventListener('unhandledrejection', failed);
    window.addEventListener('online', back);
    return () => {
      window.removeEventListener('unhandledrejection', failed);
      window.removeEventListener('online', back);
    };
  }, []);
  return (
    <div role="alert" className="fixed bottom-4 inset-x-4 z-[70] flex justify-center pointer-events-none">
      {text && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-xl bg-red-600 text-white px-4 py-2 text-sm shadow-lg">
          <span>{text}</span>
          <button type="button" onClick={() => setText(null)} aria-label="Close this message" className="p-1 rounded hover:bg-red-700">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
