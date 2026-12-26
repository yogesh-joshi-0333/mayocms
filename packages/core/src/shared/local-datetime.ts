/**
 * @module shared/local-datetime.ts
 * @description Dates are stored in UTC and typed in the person's own time zone. `<input type="datetime-local">` holds a
 * local time without a zone, so a stored value must be converted; cutting the UTC text would shift it on every save.
 */

/** Tomorrow 09:00 in the browser's time zone, as a datetime-local value (the start for "Scheduled", never "now"). */
export function tomorrowLocalInput(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0);
  return isoToLocalInput(d.toISOString());
}

/** A stored date (ISO, UTC) as the value of a datetime-local input, in the browser's time zone. '' when empty or invalid. */
export function isoToLocalInput(iso: unknown): string {
  const d = typeof iso === 'string' && iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
