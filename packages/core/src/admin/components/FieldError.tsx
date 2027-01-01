/**
 * Field-level server errors, the model-records pattern for every form:
 * the API answers a refused save with `error.details` naming each field
 * (`[{ path, message }]`, or `{ field }` for a single clash); the form
 * shows that message under the field, marks it `aria-invalid` and points
 * `aria-describedby` at the message, so nobody has to map one message at
 * the top of the form to the box it belongs to.
 */

export type FieldErrors = Record<string, string>;

/** The per-field messages in an API error body; `{}` when it names no field. */
export function fieldErrorsFrom(error: unknown): FieldErrors {
  const errors: FieldErrors = {};
  if (!error || typeof error !== 'object') return errors;
  const { message, details } = error as { message?: unknown; details?: unknown };
  if (Array.isArray(details)) {
    for (const detail of details) {
      if (!detail || typeof detail !== 'object') continue;
      const { path, message: text } = detail as { path?: unknown; message?: unknown };
      if (typeof path === 'string' && path && typeof text === 'string' && text && !(path in errors)) {
        errors[path] = text;
      }
    }
  } else if (details && typeof details === 'object') {
    const { field } = details as { field?: unknown };
    if (typeof field === 'string' && field && typeof message === 'string' && message) errors[field] = message;
  }
  return errors;
}

/** Spread onto the refused field's control; empty when the field is fine. */
export function invalidProps(
  errors: FieldErrors,
  field: string,
  id: string,
): { 'aria-invalid'?: true; 'aria-describedby'?: string } {
  return errors[field] ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` } : {};
}

/** The refusal text under its field; renders nothing when the field is fine. */
export function FieldError({ id, errors, field }: { id: string; errors: FieldErrors; field: string }) {
  const message = errors[field];
  if (!message) return null;
  return (
    <p id={`${id}-error`} className="text-xs text-red-300 mt-1">
      {message}
    </p>
  );
}

/** Drops one field's refusal once the person edits that field. */
export function withoutFieldError(errors: FieldErrors, field: string): FieldErrors {
  if (!(field in errors)) return errors;
  const next = { ...errors };
  delete next[field];
  return next;
}

/**
 * Moves focus to the first refused field the form can show (after the
 * render that shows it, e.g. a tab switch). Returns false when none of
 * the named fields is on screen, so the caller keeps its top message.
 */
export function focusFirstFieldError(errors: FieldErrors, idForField: (field: string) => string | undefined): boolean {
  const field = Object.keys(errors).find((name) => idForField(name));
  if (!field) return false;
  const id = idForField(field)!;
  window.setTimeout(() => document.getElementById(id)?.focus(), 0);
  return true;
}
