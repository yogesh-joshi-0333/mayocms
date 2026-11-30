import { describe, it, expect } from 'vitest';
import { base32Decode, base32Encode, hotp, matchTotp } from '../../src/server/services/auth/totp-service.js';

const RFC_KEY = Buffer.from('12345678901234567890', 'ascii');

describe('C19: TOTP (RFC 6238 / RFC 4226)', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];
    for (const [t, expected] of vectors) expect(hotp(RFC_KEY, Math.floor(t / 30), 8)).toBe(expected);
  });

  it('round-trips base32', () => {
    expect(base32Encode(RFC_KEY)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ').equals(RFC_KEY)).toBe(true);
  });

  it('accepts ±1 step of clock drift and rejects malformed codes', () => {
    const secret = base32Encode(RFC_KEY);
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(matchTotp(secret, hotp(RFC_KEY, step), now)).toBe(step);
    expect(matchTotp(secret, hotp(RFC_KEY, step - 1), now)).toBe(step - 1);
    expect(matchTotp(secret, hotp(RFC_KEY, step - 2), now)).toBeNull();
    expect(matchTotp(secret, '12345', now)).toBeNull();
    expect(matchTotp(secret, 'abcdef', now)).toBeNull();
  });
});
