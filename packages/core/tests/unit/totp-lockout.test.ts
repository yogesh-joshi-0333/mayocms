import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_FAILED_CODES,
  TOTP_LOCK_MS,
  clearTotpFailures,
  isTotpLocked,
  recordFailedTotpCode,
} from '../../src/server/services/auth/totp-service.js';
import { memorySharedState } from '../../src/server/services/shared/shared-state.js';

// Security follow-up F1: wrong authenticator codes are counted per account across all login tickets, so a known
// password cannot be used to keep guessing the 6-digit code.
describe('two-factor lockout', () => {
  const T0 = 1_800_000_000_000;
  beforeEach(() => {
    memorySharedState.clear('totp');
  });

  it('is open until the limit of wrong codes, then locked for an hour', async () => {
    for (let i = 0; i < MAX_FAILED_CODES - 1; i++) await recordFailedTotpCode('u1', T0 + i);
    expect(await isTotpLocked('u1', T0 + 1000)).toBe(false);
    await recordFailedTotpCode('u1', T0 + 2000);
    expect(await isTotpLocked('u1', T0 + 3000)).toBe(true);
    expect(await isTotpLocked('u1', T0 + TOTP_LOCK_MS - 60_000)).toBe(true);
    expect(await isTotpLocked('u1', T0 + 2000 + TOTP_LOCK_MS + 1000)).toBe(false);
  });

  it('checking the lock does not extend it or count as a failure', async () => {
    for (let i = 0; i < MAX_FAILED_CODES; i++) await recordFailedTotpCode('u2', T0);
    for (let i = 0; i < 20; i++) expect(await isTotpLocked('u2', T0 + 1000 + i)).toBe(true);
    expect(await isTotpLocked('u2', T0 + TOTP_LOCK_MS + 5000)).toBe(false);
  });

  it('is per account, and a correct code clears the failures', async () => {
    for (let i = 0; i < MAX_FAILED_CODES - 1; i++) await recordFailedTotpCode('u3', T0);
    expect(await isTotpLocked('u4', T0)).toBe(false);
    await clearTotpFailures('u3');
    await recordFailedTotpCode('u3', T0);
    expect(await isTotpLocked('u3', T0)).toBe(false);
  });
});
