/**
 * A same-site path from an untrusted `next=` value, or `fallback`. Checking the first characters is not enough:
 * browsers drop tab/CR/LF and read "\" as "/", so "/<TAB>/evil.com" is //evil.com. Resolve it like a browser
 * would and keep it only when it stays on this site.
 */
export function safeLocalPath(raw: string | null | undefined, fallback: string): string {
  if (!raw || !raw.startsWith('/')) return fallback;
  const base = 'http://mayo.invalid';
  try {
    const url = new URL(raw, base);
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : fallback;
  } catch {
    return fallback;
  }
}
