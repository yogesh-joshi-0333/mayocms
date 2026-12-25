import { describe, expect, it } from 'vitest';
import { WEBHOOK_RETRY_DELAYS_MS } from '../../src/server/services/jobs/builtin-jobs.js';

describe('webhook retry policy', () => {
  it('backs off from 1 minute up to 12 hours, increasing', () => {
    expect(WEBHOOK_RETRY_DELAYS_MS[0]).toBe(60_000);
    expect(WEBHOOK_RETRY_DELAYS_MS.at(-1)).toBe(12 * 3_600_000);
    for (let i = 1; i < WEBHOOK_RETRY_DELAYS_MS.length; i++) {
      expect(WEBHOOK_RETRY_DELAYS_MS[i]).toBeGreaterThan(WEBHOOK_RETRY_DELAYS_MS[i - 1]!);
    }
  });
});
