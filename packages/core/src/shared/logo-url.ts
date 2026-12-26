/**
 * @module shared/logo-url.ts
 * @description Checks a logo address and turns it into a full address. Used when it is saved and when a page is drawn.
 */

const BASE = 'http://mayo.invalid';

/** The full address of a logo, or null when it is empty or not a web address. Never throws. */
export function resolveLogoUrl(value: string | null | undefined, base: string = BASE): string | null {
  const text = (value ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(text, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** True for an empty value, a path on this site (`/uploads/logo.png`) or a full http(s) address. */
export function isValidLogoUrl(value: string | null | undefined): boolean {
  const text = (value ?? '').trim();
  return text === '' || resolveLogoUrl(text) !== null;
}

export const LOGO_URL_MESSAGE = 'The logo address must be a picture from Media or a full web address starting with https://';
