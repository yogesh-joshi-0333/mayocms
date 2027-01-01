import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, HelpCircle, Info } from 'lucide-react';
import { brandStyle } from '../ui';

/**
 * Mayo's own dialogs (confirm, prompt, alert) instead of the browser's window.confirm/prompt/alert.
 * Call `await confirmDialog(...)`, `await promptDialog(...)` or `await alertDialog(...)` anywhere in the
 * admin; <DialogHost /> (mounted once in main.tsx) renders them one at a time.
 */

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  /** Red confirm button for destructive actions (delete, restore over data, …). */
  danger?: boolean;
}

export interface PromptOptions {
  title: string;
  message?: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  /** Hide what is typed (a password) and tell the browser not to store it. */
  secret?: boolean;
  /** Return an error message to keep the dialog open, or null when the value is fine. */
  validate?: (value: string) => string | null;
}

export interface FormField {
  name: string;
  label: string;
  defaultValue?: string;
  placeholder?: string;
  /** Show a select with these choices instead of a text box. */
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  /** Hide what is typed (a password). */
  secret?: boolean;
  /** A box for several lines. */
  multiline?: boolean;
}

export interface FormOptions {
  title: string;
  message?: string;
  fields: FormField[];
  confirmText?: string;
  cancelText?: string;
}

export interface AlertOptions {
  title: string;
  message?: string;
  okText?: string;
}

type Request =
  | { kind: 'confirm'; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'prompt'; opts: PromptOptions; resolve: (value: string | null) => void }
  | { kind: 'alert'; opts: AlertOptions; resolve: () => void }
  | { kind: 'form'; opts: FormOptions; resolve: (values: Record<string, string> | null) => void };

let enqueue: ((req: Request) => void) | null = null;
let accent: string | undefined;

/** The admin colour for the dialogs' main button (set from the branding settings). */
export function setDialogAccent(color: string | undefined): void {
  accent = color;
}
const pending: Request[] = [];

function push(req: Request): void {
  if (enqueue) enqueue(req);
  else pending.push(req);
}

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => push({ kind: 'confirm', opts, resolve }));
}

export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => push({ kind: 'prompt', opts, resolve }));
}

/** Several fields in one dialog; resolves with { name: value } or null when cancelled. */
export function formDialog(opts: FormOptions): Promise<Record<string, string> | null> {
  return new Promise((resolve) => push({ kind: 'form', opts, resolve }));
}

export function alertDialog(opts: AlertOptions): Promise<void> {
  return new Promise((resolve) => push({ kind: 'alert', opts, resolve }));
}

/** Which button gets the focus when a dialog opens: a destructive question starts on Cancel, so a stray Enter does no harm. */
export function dialogStartsOnCancel(req: Request): boolean {
  return req.kind === 'confirm' && req.opts.danger === true;
}

/** The index Tab or Shift+Tab moves to inside a dialog with `count` controls: it wraps instead of leaving the dialog. */
export function nextDialogFocus(count: number, current: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return backwards ? count - 1 : 0;
  return backwards ? (current - 1 + count) % count : (current + 1) % count;
}

export function DialogHost() {
  const [queue, setQueue] = useState<Request[]>([]);

  useEffect(() => {
    enqueue = (req) => setQueue((q) => [...q, req]);
    if (pending.length) setQueue((q) => [...q, ...pending.splice(0)]);
    return () => {
      enqueue = null;
    };
  }, []);

  const current = queue[0];
  if (!current) return null;
  const done = () => setQueue((q) => q.slice(1));
  return <DialogView key={queue.length + current.opts.title} req={current} onDone={done} />;
}

/** Exported for tests; the admin renders it through <DialogHost />. */
export function DialogView({ req, onDone }: { req: Request; onDone: () => void }) {
  const [value, setValue] = useState(req.kind === 'prompt' ? (req.opts.defaultValue ?? '') : '');
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>(() =>
    req.kind === 'form' ? Object.fromEntries(req.opts.fields.map((f) => [f.name, f.defaultValue ?? f.options?.[0]?.value ?? ''])) : {}
  );
  const firstFieldRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const previousFocus = useRef<Element | null>(null);

  const cancel = () => {
    if (req.kind === 'confirm') req.resolve(false);
    else if (req.kind === 'prompt' || req.kind === 'form') req.resolve(null);
    else req.resolve();
    onDone();
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (req.kind === 'prompt') {
      const problem = req.opts.validate?.(value) ?? null;
      if (problem) {
        setError(problem);
        inputRef.current?.focus();
        return;
      }
      req.resolve(value);
    } else if (req.kind === 'form') {
      const missing = req.opts.fields.find((f) => f.required && !values[f.name]?.trim());
      if (missing) {
        setError(`${missing.label} is required.`);
        return;
      }
      req.resolve(values);
    } else if (req.kind === 'confirm') req.resolve(true);
    else req.resolve();
    onDone();
  };

  useEffect(() => {
    previousFocus.current = document.activeElement;
    if (req.kind === 'prompt') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (req.kind === 'form') firstFieldRef.current?.focus();
    else if (dialogStartsOnCancel(req) && cancelRef.current) cancelRef.current.focus();
    else confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      } else if (e.key === 'Tab' && formRef.current) {
        // Keep the focus inside the dialog: wrap from the last control to the first and back.
        const controls = Array.from(formRef.current.querySelectorAll<HTMLElement>('input, select, button, textarea, [tabindex]:not([tabindex="-1"])')).filter(
          (el) => !(el as HTMLButtonElement).disabled
        );
        const next = nextDialogFocus(controls.length, controls.indexOf(document.activeElement as HTMLElement), e.shiftKey);
        if (next >= 0) {
          e.preventDefault();
          controls[next]?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (previousFocus.current instanceof HTMLElement) previousFocus.current.focus();
    };
  }, []);

  const danger = req.kind === 'confirm' && req.opts.danger;
  const Icon = danger ? AlertTriangle : req.kind === 'alert' ? Info : HelpCircle;
  const confirmText =
    req.kind === 'alert' ? (req.opts.okText ?? 'OK') : (req.opts.confirmText ?? (req.kind === 'confirm' ? 'Confirm' : 'Save'));
  const cancelText = req.kind === 'alert' ? null : (req.opts.cancelText ?? 'Cancel');
  const titleId = 'mayo-dialog-title';
  const descId = 'mayo-dialog-desc';

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <form
        ref={formRef}
        role={danger ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={req.opts.message ? descId : undefined}
        onSubmit={submit}
        className="w-full max-w-md max-h-full overflow-y-auto rounded-3xl glass-strong border border-slate-700 shadow-2xl p-6"
      >
        <div className="flex items-start gap-3">
          <span className={`shrink-0 rounded-full p-2 ${danger ? 'bg-red-500/15 text-red-400' : 'bg-slate-800 text-slate-300'}`}>
            <Icon className="w-5 h-5" aria-hidden="true" />
          </span>
          <div className="flex-1 min-w-0">
            <h2 id={titleId} className="text-base font-bold text-slate-100">
              {req.opts.title}
            </h2>
            {req.opts.message && (
              <p id={descId} className="mt-1 text-sm text-slate-400 whitespace-pre-line">
                {req.opts.message}
              </p>
            )}
            {req.kind === 'prompt' && (
              <div className="mt-4">
                {req.opts.label && (
                  <label htmlFor="mayo-dialog-input" className="block text-xs font-medium text-slate-300 mb-1">
                    {req.opts.label}
                  </label>
                )}
                <input
                  id="mayo-dialog-input"
                  ref={inputRef}
                  type={req.opts.secret ? 'password' : 'text'}
                  autoComplete={req.opts.secret ? 'current-password' : undefined}
                  value={value}
                  placeholder={req.opts.placeholder}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setError(null);
                  }}
                  aria-labelledby={req.opts.label ? undefined : titleId}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'mayo-dialog-error' : undefined}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-slate-400"
                />
                {error && (
                  <p id="mayo-dialog-error" className="mt-1 text-xs text-red-400" role="alert">
                    {error}
                  </p>
                )}
              </div>
            )}
            {req.kind === 'form' && (
              <div className="mt-4 space-y-3">
                {req.opts.fields.map((f, i) => {
                  const id = `mayo-dialog-field-${f.name}`;
                  const common = {
                    id,
                    value: values[f.name] ?? '',
                    'aria-required': f.required ? true : undefined,
                    className: 'w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-slate-400',
                  };
                  return (
                    <div key={f.name}>
                      <label htmlFor={id} className="block text-xs font-medium text-slate-300 mb-1">
                        {f.label}
                        {f.required && <span className="text-red-400"> *</span>}
                      </label>
                      {f.options ? (
                        <select
                          {...common}
                          ref={i === 0 ? (el) => { firstFieldRef.current = el; } : undefined}
                          onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                        >
                          {f.options.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      ) : f.multiline ? (
                        <textarea
                          {...common}
                          rows={3}
                          ref={i === 0 ? (el) => { firstFieldRef.current = el; } : undefined}
                          placeholder={f.placeholder}
                          onChange={(e) => {
                            setValues((v) => ({ ...v, [f.name]: e.target.value }));
                            setError(null);
                          }}
                        />
                      ) : (
                        <input
                          {...common}
                          type={f.secret ? 'password' : 'text'}
                          autoComplete={f.secret ? 'new-password' : undefined}
                          ref={i === 0 ? (el) => { firstFieldRef.current = el; } : undefined}
                          placeholder={f.placeholder}
                          onChange={(e) => {
                            setValues((v) => ({ ...v, [f.name]: e.target.value }));
                            setError(null);
                          }}
                        />
                      )}
                    </div>
                  );
                })}
                {error && (
                  <p className="text-xs text-red-400" role="alert">
                    {error}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {cancelText && (
            <button ref={cancelRef} type="button" onClick={cancel} className="px-4 py-2 rounded-xl text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700">
              {cancelText}
            </button>
          )}
          <button
            ref={confirmRef}
            type="submit"
            className={`px-4 py-2 rounded-xl text-sm font-semibold text-white ${danger ? 'bg-red-600 hover:bg-red-500' : ''}`}
            style={danger ? undefined : brandStyle(accent)}
          >
            {confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
