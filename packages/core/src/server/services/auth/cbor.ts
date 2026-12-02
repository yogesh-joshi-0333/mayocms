/**
 * @module services/auth/cbor.ts
 * @description Minimal strict CBOR (RFC 8949) decoder for the subset WebAuthn uses:
 * unsigned/negative ints, byte and text strings, arrays, maps, false/true/null/undefined.
 * Rejects indefinite lengths, tags, floats, duplicate map keys, truncated input and deep nesting.
 */

export class CborError extends Error {}

export type CborValue = number | Buffer | string | boolean | null | undefined | CborValue[] | Map<CborValue, CborValue>;

const MAX_DEPTH = 16;

/** Decodes one item starting at `offset`; returns the value and the offset just after it. */
export function decodeCborItem(buf: Buffer, offset = 0, depth = 0): [CborValue, number] {
  if (depth > MAX_DEPTH) throw new CborError('CBOR nesting too deep');
  if (offset >= buf.length) throw new CborError('CBOR truncated');
  const initial = buf[offset]!;
  const major = initial >> 5;
  const info = initial & 0x1f;
  let pos = offset + 1;

  if (major === 7) {
    if (info === 20) return [false, pos];
    if (info === 21) return [true, pos];
    if (info === 22) return [null, pos];
    if (info === 23) return [undefined, pos];
    throw new CborError('Unsupported CBOR simple value or float');
  }

  let arg: number;
  if (info < 24) arg = info;
  else if (info >= 24 && info <= 27) {
    const size = 1 << (info - 24);
    if (pos + size > buf.length) throw new CborError('CBOR truncated');
    const big = size === 8 ? buf.readBigUInt64BE(pos) : BigInt(buf.readUIntBE(pos, size));
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError('CBOR integer too large');
    arg = Number(big);
    pos += size;
  } else throw new CborError('Indefinite or reserved CBOR length');

  switch (major) {
    case 0:
      return [arg, pos];
    case 1:
      return [-1 - arg, pos];
    case 2:
    case 3: {
      if (arg > buf.length - pos) throw new CborError('CBOR truncated');
      const bytes = buf.subarray(pos, pos + arg);
      pos += arg;
      if (major === 2) return [Buffer.from(bytes), pos];
      const text = new TextDecoder('utf-8', { fatal: true });
      try {
        return [text.decode(bytes), pos];
      } catch {
        throw new CborError('Invalid UTF-8 in CBOR text');
      }
    }
    case 4: {
      // Every item takes at least one byte, so a count beyond the remaining bytes is malformed.
      if (arg > buf.length - pos) throw new CborError('CBOR truncated');
      const out: CborValue[] = [];
      for (let i = 0; i < arg; i++) {
        const [v, next] = decodeCborItem(buf, pos, depth + 1);
        out.push(v);
        pos = next;
      }
      return [out, pos];
    }
    case 5: {
      if (arg * 2 > buf.length - pos) throw new CborError('CBOR truncated');
      const out = new Map<CborValue, CborValue>();
      for (let i = 0; i < arg; i++) {
        const [k, afterKey] = decodeCborItem(buf, pos, depth + 1);
        if (typeof k !== 'number' && typeof k !== 'string') throw new CborError('Unsupported CBOR map key');
        if (out.has(k)) throw new CborError('Duplicate CBOR map key');
        const [v, afterValue] = decodeCborItem(buf, afterKey, depth + 1);
        out.set(k, v);
        pos = afterValue;
      }
      return [out, pos];
    }
    default:
      throw new CborError('Unsupported CBOR tag');
  }
}

/** Decodes a buffer holding exactly one CBOR item (trailing bytes are an error). */
export function decodeCbor(buf: Buffer): CborValue {
  const [value, end] = decodeCborItem(buf, 0);
  if (end !== buf.length) throw new CborError('Trailing bytes after CBOR item');
  return value;
}
