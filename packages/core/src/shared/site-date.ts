/**
 * @module shared/site-date.ts
 * @description Dates on the public site, in the site's time zone and date format (Settings → Reading).
 * Dates are stored in UTC. The format uses tokens like `YYYY-MM-DD` or `D MMMM YYYY`; text in `[brackets]` is kept as is.
 */

export interface SiteDateSettings {
  /** IANA time zone, e.g. `Asia/Kolkata`. Unknown or empty means UTC. */
  timezone?: string | null;
  /** Format tokens, e.g. `YYYY-MM-DD`. Empty means `YYYY-MM-DD`. */
  dateFormat?: string | null;
}

export const DEFAULT_DATE_FORMAT = 'YYYY-MM-DD';

/** True when `tz` is a time zone this Node.js knows (IANA name or `UTC`). */
export function isValidTimeZone(tz: unknown): boolean {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 60) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/** Every time zone name this runtime knows, for a search list (falls back to a short common list). */
export function timeZoneNames(): string[] {
  try {
    const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone');
    if (list && list.length) {
      // ICU lists some zones under old names (Asia/Calcutta); add the names people actually type.
      const extra = ['UTC', 'Asia/Kolkata', 'Asia/Kathmandu', 'Asia/Ho_Chi_Minh', 'Europe/Kyiv'].filter((n) => !list.includes(n) && isValidTimeZone(n));
      return [...extra, ...list];
    }
  } catch {
    /* fall through */
  }
  return ['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Sydney'];
}

const TOKEN = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|dddd|ddd|DD|D|HH|H|hh|h|mm|ss|A|a/g;

const two = (n: number) => String(n).padStart(2, '0');

/**
 * Formats a stored date for visitors. Returns '' for an empty or invalid date.
 * Tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A a.
 */
export function formatSiteDate(value: string | number | Date | null | undefined, settings: SiteDateSettings = {}): string {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const timeZone = isValidTimeZone(settings.timezone) ? settings.timezone!.trim() : 'UTC';
  const format = settings.dateFormat?.trim() ? settings.dateFormat.trim().slice(0, 40) : DEFAULT_DATE_FORMAT;

  const parts: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
    weekday: 'long',
  }).formatToParts(d)) {
    parts[p.type] = p.value;
  }
  const names = (opt: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone, ...opt }).format(d);
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;

  return format.replace(TOKEN, (token, literal: string | undefined) => {
    if (literal !== undefined) return literal;
    switch (token) {
      case 'YYYY': return String(year).padStart(4, '0');
      case 'YY': return two(year % 100);
      case 'MMMM': return names({ month: 'long' });
      case 'MMM': return names({ month: 'short' });
      case 'MM': return two(month);
      case 'M': return String(month);
      case 'dddd': return parts.weekday ?? '';
      case 'ddd': return names({ weekday: 'short' });
      case 'DD': return two(day);
      case 'D': return String(day);
      case 'HH': return two(hour);
      case 'H': return String(hour);
      case 'hh': return two(hour12);
      case 'h': return String(hour12);
      case 'mm': return two(Number(parts.minute));
      case 'ss': return two(Number(parts.second));
      case 'A': return hour < 12 ? 'AM' : 'PM';
      case 'a': return hour < 12 ? 'am' : 'pm';
      default: return token;
    }
  });
}

/** Date and time for visitors: the site's date format, with ` HH:mm` when that format has no time of its own. */
export function formatSiteDateTime(value: string | number | Date | null | undefined, settings: SiteDateSettings = {}): string {
  const format = settings.dateFormat?.trim() || DEFAULT_DATE_FORMAT;
  const hasTime = /[Hh]/.test(format.replace(/\[[^\]]*\]/g, ''));
  return formatSiteDate(value, { ...settings, dateFormat: hasTime ? format : `${format.slice(0, 34)} HH:mm` });
}

/** A time without a zone (`2027-02-01T10:00:00`), read in the site's time zone, as UTC ISO. Null when invalid. */
export function siteTimeToIso(local: string, timezone?: string | null): string | null {
  const wanted = Date.parse(`${local.trim().replace(' ', 'T')}Z`);
  if (Number.isNaN(wanted)) return null;
  const shown = (at: number) => Date.parse(`${formatSiteDate(at, { timezone, dateFormat: 'YYYY-MM-DD[T]HH:mm:ss' })}Z`);
  // Twice: the first guess can lie on the other side of a change to or from summer time.
  let at = wanted;
  for (let i = 0; i < 2; i++) at += wanted - shown(at);
  return new Date(at).toISOString();
}

/** A stored date (ISO, UTC) as a `datetime-local` value in the site's time zone. '' when empty or invalid. */
export function isoToSiteInput(iso: unknown, timezone?: string | null): string {
  if (typeof iso !== 'string' || !iso || Number.isNaN(Date.parse(iso))) return '';
  return formatSiteDate(iso, { timezone, dateFormat: 'YYYY-MM-DD[T]HH:mm' });
}

/** Tomorrow 09:00 in the site's time zone, as a `datetime-local` value (the start for "Scheduled", never "now"). */
export function tomorrowSiteInput(timezone?: string | null, now: Date = new Date()): string {
  const [year, month, day] = formatSiteDate(now, { timezone, dateFormat: 'YYYY-MM-DD' }).split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return `${next.toISOString().slice(0, 10)}T09:00`;
}

/** A `datetime-local` value typed in the editor, read in the site's time zone, as UTC ISO. Null when empty/invalid. */
export function siteInputToIso(local: unknown, timezone?: string | null): string | null {
  if (typeof local !== 'string' || !local.trim()) return null;
  const text = local.trim();
  return siteTimeToIso(text.length === 16 ? `${text}:00` : text, timezone);
}
