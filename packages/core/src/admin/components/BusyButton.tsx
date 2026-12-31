import { isValidElement, useEffect, useRef, useState, type ButtonHTMLAttributes, type MouseEvent } from 'react';
import { Loader2 } from 'lucide-react';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  /** Return the promise of the action: the button shows a spinner and ignores clicks until it settles. */
  onClick: (event: MouseEvent<HTMLButtonElement>) => unknown;
};

/** Runs the action unless it is still running. A failed action frees the button again. */
export async function runOnce(running: { current: boolean }, action: () => unknown, onBusy: (busy: boolean) => void): Promise<void> {
  if (running.current) return;
  running.current = true;
  try {
    const result = action();
    if (result instanceof Promise) {
      onBusy(true);
      await result;
    }
  } finally {
    running.current = false;
    onBusy(false);
  }
}

/**
 * A button for an action that talks to the server. A second click or key press while the action runs does
 * nothing. It uses aria-disabled, not disabled, so keyboard focus stays here after a confirm dialog closes.
 */
export function BusyButton({ onClick, children, className = '', disabled, ...rest }: Props) {
  const running = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const click = (event: MouseEvent<HTMLButtonElement>) =>
    runOnce(running, () => onClick(event), (now) => { if (mounted.current) setBusy(now); });

  // An icon-only button swaps its icon for the spinner; a text button keeps its words.
  const iconOnly = isValidElement(children) && typeof children.type !== 'string';
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={(event) => void click(event)}
      className={busy ? `${className} opacity-60 cursor-progress` : className}
    >
      {busy && <Loader2 className={`${iconOnly ? 'w-4 h-4' : 'w-3.5 h-3.5 mr-1.5 inline-block align-[-2px]'} animate-spin`} aria-hidden="true" />}
      {busy && iconOnly ? null : children}
    </button>
  );
}
