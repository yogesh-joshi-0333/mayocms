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

describe('plugin outbound fetch limit (PLUGIN-005, PLUGIN-015)', () => {
  it('has an hourly limit and the loader checks it before ctx.http.fetch', async () => {
    const limits = (await import('../../src/server/services/plugins/plugin-limits.js')) as Record<string, unknown>;
    expect(limits.FETCH_PER_HOUR).toBe(600);
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/server/services/plugins/plugin-loader.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/takeHourlyToken\('fetch', slug, FETCH_PER_HOUR\)/);
  });
});

describe('plugin host-call quota per minute (#134)', () => {
  it('refuses calls over the limit within a minute and resets after it', async () => {
    const { RPC_PER_MINUTE, takeWindowToken } = await import('../../src/server/services/plugins/plugin-limits.js');
    const t0 = 9_000_000;
    for (let i = 0; i < RPC_PER_MINUTE; i++) expect(takeWindowToken('rpc', 'loopy', RPC_PER_MINUTE, 60_000, t0)).toBe(true);
    expect(takeWindowToken('rpc', 'loopy', RPC_PER_MINUTE, 60_000, t0 + 1000)).toBe(false);
    expect(takeWindowToken('rpc', 'calm', RPC_PER_MINUTE, 60_000, t0 + 1000)).toBe(true);
    expect(takeWindowToken('rpc', 'loopy', RPC_PER_MINUTE, 60_000, t0 + 60_000)).toBe(true);
  });

  it('the loader checks the quota before any host call', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../src/server/services/plugins/plugin-loader.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/takeWindowToken\('rpc', slug, RPC_PER_MINUTE, 60_000\)/);
  });
});
