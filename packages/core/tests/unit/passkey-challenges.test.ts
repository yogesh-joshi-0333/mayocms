import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  createPasskeyChallenge,
  MAX_PENDING_CHALLENGES,
  pendingChallengeCount,
} from '../../src/server/services/auth/passkey-service.js';

describe('passkey challenge store (B2: bounded memory)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses new challenges once the cap is reached, then recovers after expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const start = pendingChallengeCount();
    for (let i = start; i < MAX_PENDING_CHALLENGES; i++) await createPasskeyChallenge();
    expect(pendingChallengeCount()).toBe(MAX_PENDING_CHALLENGES);

    await expect(createPasskeyChallenge()).rejects.toThrowError(/Too many pending passkey requests/);

    // After the 5-minute TTL, expired entries are swept and new challenges work again.
    vi.setSystemTime(new Date('2026-01-01T00:06:00Z'));
    await expect(createPasskeyChallenge()).resolves.toBeTypeOf('string');
    expect(pendingChallengeCount()).toBe(1);
  });
});
