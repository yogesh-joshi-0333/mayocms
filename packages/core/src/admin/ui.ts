/**
 * Admin primary buttons use the admin colour (Settings → Branding, or the palette button), which is
 * separate from the public site colour. It can be one colour or a two-colour gradient.
 */
import { accentStyle } from '../shared/contrast';

export const brandStyle = accentStyle;

/** `1 page`, `3 pages`, `2 matches` (with 'es'). */
export const counted = (n: number, word: string, plural = 's'): string => `${n} ${word}${n === 1 ? '' : plural}`;

/** Preset admin colours: single colours and two-colour mixes. Each keeps 4.5:1 button text. */
export const ADMIN_PRESETS: Array<{ label: string; value: string }> = [
  { label: 'Graphite', value: '#111113' },
  { label: 'Violet and teal', value: '#6d28d9,#0e7490' },
  { label: 'Coral and gold', value: '#ff6b6b,#f2c14e' },
  { label: 'Ocean', value: '#1d4ed8,#0e7490' },
  { label: 'Forest', value: '#166534,#15803d' },
  { label: 'Sunset', value: '#c2410c,#be123c' },
  { label: 'Berry', value: '#be185d,#7e22ce' },
  { label: 'Gold', value: '#e6b422' },
  { label: 'Sky', value: '#4da3ff' },
  { label: 'Mint', value: '#2dd4bf' },
];

/** Preset site colours: single colours, because themes use the site colour as one value. */
export const SITE_PRESETS: Array<{ label: string; value: string }> = [
  { label: 'Blue', value: '#2563eb' },
  { label: 'Graphite', value: '#111113' },
  { label: 'Violet', value: '#7c3aed' },
  { label: 'Teal', value: '#0f766e' },
  { label: 'Green', value: '#15803d' },
  { label: 'Orange', value: '#c2410c' },
  { label: 'Red', value: '#dc2626' },
  { label: 'Pink', value: '#db2777' },
  { label: 'Gold', value: '#b45309' },
  { label: 'Slate', value: '#475569' },
];

/**
 * A readable message for a failed API call: the API's own message when the body is JSON with
 * `error.message`, otherwise the fallback (never a raw body or a JSON parse error).
 */
/** Plain words for a thrown error: never "Failed to fetch" (QA U7/U41) or a JSON parser's complaint about a proxy page. */
export function plainErrorMessage(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message.trim() : '';
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return 'Mayo could not be reached. Check your connection and try again.';
  }
  // Only the parser's own wording: the server's plain "… is not valid JSON." sentence is kept.
  if (!message || /unexpected token .* (is not valid json|in json\b)|unexpected end of json input|json\.parse|json parse error|failed to execute 'json'/i.test(message)) return fallback;
  return message;
}

/** A stored status in plain words: `partially_refunded` reads "Partly refunded" (QA U27). */
export function plainStatusLabel(status: string): string {
  const known: Record<string, string> = {
    partially_refunded: 'Partly refunded',
    past_due: 'Payment overdue',
    canceled: 'Cancelled',
    cancelled: 'Cancelled',
  };
  if (known[status]) return known[status];
  const words = status.replace(/[_-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : status;
}

export async function failureMessage(res: Response, fallback: string): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: unknown } } | null;
    const message = json?.error?.message;
    if (typeof message === 'string' && message.trim()) return message;
  } catch {
    // Not JSON (a proxy error page, an empty body): use the fallback.
  }
  return fallback;
}

/** `ref` for a form that opens below a list: brings it into view and puts the cursor in its first box. */
export function showOpenedForm(form: HTMLElement | null): void {
  if (!form) return;
  form.scrollIntoView({ block: 'start' });
  form.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
}
