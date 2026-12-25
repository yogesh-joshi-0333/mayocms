import { describe, expect, it } from 'vitest';
import { cronSecretOk, cronThrottled, noteBadCronTry, resetCronThrottle } from '../../src/server/services/jobs/cron-endpoint.js';

describe('cron endpoint helpers', () => {
  it('accepts only the exact Bearer secret, and never a short one', () => {
    expect(cronSecretOk('Bearer abcdefghijklmnop', 'abcdefghijklmnop')).toBe(true);
    expect(cronSecretOk('Bearer abcdefghijklmnoq', 'abcdefghijklmnop')).toBe(false);
    expect(cronSecretOk(undefined, 'abcdefghijklmnop')).toBe(false);
    expect(cronSecretOk('Bearer short', 'short')).toBe(false);
    expect(cronSecretOk('Bearer x', undefined)).toBe(false);
  });
  it('throttles after 10 bad tries in a minute and recovers', () => {
    resetCronThrottle();
    for (let i = 0; i < 10; i++) expect(noteBadCronTry(1000)).toBe(false);
    expect(noteBadCronTry(1000)).toBe(true);
    expect(cronThrottled(1000)).toBe(true);
    expect(cronThrottled(1000 + 61_000)).toBe(false);
    resetCronThrottle();
  });
});
