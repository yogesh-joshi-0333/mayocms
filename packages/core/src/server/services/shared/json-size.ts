/**
 * @module services/shared/json-size.ts
 * @description Iterative size/depth measurement of JSON-like user values, so validators
 * can reject deeply nested input instead of overflowing the stack in JSON.stringify.
 */

/**
 * Deepest JSON nesting accepted anywhere in user content (blocks, attributes, a design
 * project). The block tree itself is capped far lower (MAX_DEPTH); this bound exists so
 * values the block rules do not look inside — unknown attributes, marks, `project` —
 * can still be stored with JSON.stringify, which overflows the stack on deep input.
 */
export const MAX_JSON_DEPTH = 100;

export type JsonSizeCheck =
  | { ok: true; bytes: number; chars: number }
  | { ok: false; reason: 'too-large' | 'too-deep' | 'circular' | 'unsupported' };

/** Chars and UTF-8 bytes of `JSON.stringify(s)`, or null when that alone passes a limit. */
function jsonStringSize(s: string, maxChars: number, maxBytes: number): { chars: number; bytes: number } | null {
  // Every code unit serializes to at least one char and one byte, so this exits early
  // instead of walking a string that is already over the cap on its own.
  if (s.length + 2 > maxChars || s.length + 2 > maxBytes) return null;
  let chars = 2;
  let bytes = 2;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      chars += 2; // \" \\ \b \t \n \f \r
      bytes += 2;
    } else if (code < 0x20) {
      chars += 6; // \u00XX
      bytes += 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        chars += 2;
        bytes += 4;
        i++;
      } else {
        chars += 6; // lone surrogate: \udXXX
        bytes += 6;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      chars += 6;
      bytes += 6;
    } else {
      chars += 1;
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    }
    if (chars > maxChars || bytes > maxBytes) return null;
  }
  return { chars, bytes };
}

/**
 * Measures a JSON-like value the way JSON.stringify would serialize it — iteratively,
 * with an explicit stack, so deeply nested untrusted input is rejected by the depth
 * limit instead of overflowing the call stack inside JSON.stringify. Size counting
 * stops as soon as a limit is passed, which also bounds shared (DAG) references:
 * every visit adds at least one serialized byte. Circular references and values JSON
 * cannot represent (BigInt, toJSON hooks) are refused rather than thrown on.
 */
export function checkJsonSize(
  value: unknown,
  limits: { maxBytes?: number; maxChars?: number; maxDepth?: number }
): JsonSizeCheck {
  const maxBytes = limits?.maxBytes ?? Number.POSITIVE_INFINITY;
  const maxChars = limits?.maxChars ?? Number.POSITIVE_INFINITY;
  const maxDepth = limits?.maxDepth ?? MAX_JSON_DEPTH;
  // A damaged limit must not quietly become "no limit" (or reject everything
  // for the wrong reason): the check itself is unusable, so refuse the value.
  const usable = (n: number) => typeof n === 'number' && !Number.isNaN(n) && n >= 0;
  if (!usable(maxBytes) || !usable(maxChars) || !usable(maxDepth)) return { ok: false, reason: 'unsupported' };
  let bytes = 0;
  let chars = 0;
  const add = (nChars: number, nBytes: number): boolean => {
    chars += nChars;
    bytes += nBytes;
    return chars <= maxChars && bytes <= maxBytes;
  };
  type Frame = { value: unknown; depth: number; inArray: boolean } | { exit: object };
  const stack: Frame[] = [{ value, depth: 1, inArray: false }];
  const ancestors = new Set<object>();
  try {
    while (stack.length > 0) {
      const frame = stack.pop()!;
      if ('exit' in frame) {
        ancestors.delete(frame.exit);
        continue;
      }
      const v = frame.value;
      if (v === null || typeof v === 'boolean') {
        const n = v === null ? 4 : v ? 4 : 5;
        if (!add(n, n)) return { ok: false, reason: 'too-large' };
      } else if (typeof v === 'number') {
        const n = Number.isFinite(v) ? String(v).length : 4;
        if (!add(n, n)) return { ok: false, reason: 'too-large' };
      } else if (typeof v === 'string') {
        const size = jsonStringSize(v, maxChars - chars, maxBytes - bytes);
        if (!size || !add(size.chars, size.bytes)) return { ok: false, reason: 'too-large' };
      } else if (typeof v === 'undefined' || typeof v === 'function' || typeof v === 'symbol') {
        // JSON.stringify writes null for these in arrays and omits them in objects
        // (object entries are filtered below); at the top level there is no JSON text.
        if (!frame.inArray) return { ok: false, reason: 'unsupported' };
        if (!add(4, 4)) return { ok: false, reason: 'too-large' };
      } else if (typeof v === 'bigint') {
        return { ok: false, reason: 'unsupported' };
      } else {
        if (frame.depth > maxDepth) return { ok: false, reason: 'too-deep' };
        if (ancestors.has(v)) return { ok: false, reason: 'circular' };
        if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return { ok: false, reason: 'unsupported' };
        // Only plain objects and arrays are JSON data. A Map, Set, RegExp,
        // typed array or boxed primitive would serialize as {} or reshaped
        // entries, silently losing what the caller sent.
        if (!Array.isArray(v)) {
          const proto = Object.getPrototypeOf(v) as unknown;
          if (proto !== Object.prototype && proto !== null) return { ok: false, reason: 'unsupported' };
        }
        ancestors.add(v);
        stack.push({ exit: v });
        if (Array.isArray(v)) {
          if (!add(2 + Math.max(0, v.length - 1), 2 + Math.max(0, v.length - 1))) return { ok: false, reason: 'too-large' };
          for (let i = v.length - 1; i >= 0; i--) {
            stack.push({ value: v[i], depth: frame.depth + 1, inArray: true });
          }
        } else {
          const entries: Array<[string, unknown]> = [];
          for (const key of Object.keys(v)) {
            const entry = (v as Record<string, unknown>)[key];
            if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
            entries.push([key, entry]);
          }
          if (!add(2 + Math.max(0, entries.length - 1), 2 + Math.max(0, entries.length - 1))) {
            return { ok: false, reason: 'too-large' };
          }
          for (let i = entries.length - 1; i >= 0; i--) {
            const [key, entry] = entries[i]!;
            const keySize = jsonStringSize(key, maxChars - chars, maxBytes - bytes);
            if (!keySize || !add(keySize.chars + 1, keySize.bytes + 1)) return { ok: false, reason: 'too-large' };
            stack.push({ value: entry, depth: frame.depth + 1, inArray: false });
          }
        }
      }
    }
  } catch {
    // A getter or Proxy that throws: not plain JSON data.
    return { ok: false, reason: 'unsupported' };
  }
  return { ok: true, bytes, chars };
}

