import { describe, expect, it } from 'vitest';
import { DRAFTS_PER_HOUR, takeHourlyToken } from '../../src/server/services/plugins/plugin-limits.js';

describe('plugin hourly limits (PLUGIN-005)', () => {
  it('lets a plugin create drafts up to the limit, then refuses until the hour is over', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < DRAFTS_PER_HOUR; i++) expect(takeHourlyToken('drafts', 'spammy', DRAFTS_PER_HOUR, t0 + i)).toBe(true);
    expect(takeHourlyToken('drafts', 'spammy', DRAFTS_PER_HOUR, t0 + 1000)).toBe(false);
    expect(takeHourlyToken('drafts', 'spammy', DRAFTS_PER_HOUR, t0 + 3_600_000)).toBe(true);
  });

  it('counts each plugin and each kind on its own', () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 3; i++) takeHourlyToken('drafts', 'a', 3, t0);
    expect(takeHourlyToken('drafts', 'a', 3, t0)).toBe(false);
    expect(takeHourlyToken('drafts', 'b', 3, t0)).toBe(true);
    expect(takeHourlyToken('mail', 'a', 3, t0)).toBe(true);
  });
});
