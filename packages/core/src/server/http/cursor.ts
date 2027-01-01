/**
 * @module http/cursor.ts
 * @description Opaque keyset cursors for list endpoints (task 140): a cursor is
 * the sort-key tuple of the last row of a page, base64url-encoded JSON. It is
 * not signed — it only positions a read the caller could page to anyway — but
 * it is strictly validated, so a malformed cursor is a 422, never a silent
 * restart from the first page.
 */

const MAX_CURSOR_LENGTH = 512;

/** Encodes one row's sort-key tuple (e.g. `[createdAt, id]`) as an opaque cursor. */
export function encodeCursor(parts: readonly (string | number)[]): string {
  return Buffer.from(JSON.stringify(parts), 'utf8').toString('base64url');
}

/**
 * Decodes a cursor back to its tuple, or null when it is not a cursor this
 * server could have issued for a list with `arity` sort keys.
 */
export function decodeCursor(raw: unknown, arity: number): (string | number)[] | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) return null;
  // Buffer's decoder silently ignores junk characters and padding; only the
  // exact canonical encoding encodeCursor issues may position a read.
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.toString('base64url') !== raw) return null;
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== arity) return null;
  if (!parsed.every((p) => (typeof p === 'string' && p.length > 0) || (typeof p === 'number' && Number.isFinite(p)))) return null;
  return parsed as (string | number)[];
}

/** RFC 8288 `Link: <…>; rel="next"` for a cursor page, keeping the caller's other query parameters. */
export function cursorLinkHeader(path: string, query: Record<string, unknown>, nextCursor: string): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key === 'cursor' || key === 'page') continue;
    if (typeof value === 'string') params.append(key, value);
    else if (Array.isArray(value)) for (const item of value) if (typeof item === 'string') params.append(key, item);
  }
  params.set('cursor', nextCursor);
  return `<${path}?${params.toString()}>; rel="next"`;
}
