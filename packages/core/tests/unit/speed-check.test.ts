import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript file outside the package
import { judgePath, medianMs, parseSpeedArgs, rssVerdict } from '../../../../scripts/speed-check.mjs';

describe('speed-check guards (tasks 123-125)', () => {
  it('defaults to 20,000 posts and 3 runs; the 100,000-post seeder size is allowed', () => {
    expect(parseSpeedArgs([])).toEqual({ posts: 20_000, runs: 3, json: false });
    expect(parseSpeedArgs(['--posts', '100000', '--runs', '5', '--json'])).toEqual({ posts: 100_000, runs: 5, json: true });
  });

  it('refuses a seeder size that would fill the disk, and junk instead of silently using another size', () => {
    expect(() => parseSpeedArgs(['--posts', '1000000'])).toThrow(/100,?000/);
    expect(() => parseSpeedArgs(['--posts', 'abc'])).toThrow(/--posts/);
    expect(() => parseSpeedArgs(['--posts'])).toThrow(/--posts/);
    expect(() => parseSpeedArgs(['--post', '100000'])).toThrow(/--post/);
    expect(() => parseSpeedArgs(['--runs', '0'])).toThrow(/--runs/);
    expect(() => parseSpeedArgs(['--runs', 'many'])).toThrow(/--runs/);
  });

  it('median of an even number of runs is the middle pair, not the slower one', () => {
    expect(medianMs([100, 300])).toBe(200);
    expect(medianMs([900, 100, 200])).toBe(200);
    expect(medianMs([42])).toBe(42);
  });

  it('a path fails when any run answered an error, even if the last one was fine', () => {
    expect(judgePath({ timesMs: [100, 110, 105], statuses: [500, 200, 200], limitMs: 500 }).ok).toBe(false);
    expect(judgePath({ timesMs: [100, 110, 105], statuses: [200, 200, 200], limitMs: 500 }).ok).toBe(true);
    expect(judgePath({ timesMs: [600, 610, 605], statuses: [200, 200, 200], limitMs: 500 }).ok).toBe(false);
  });

  it('RSS is judged on the peak against the 1 GB cap, with growth reported', () => {
    const mb = 1024 * 1024;
    const over = rssVerdict({ beforeBytes: 200 * mb, peakBytes: 1025 * mb });
    expect(over.ok).toBe(false);
    expect(over.rssMb).toBe(1025);
    expect(over.rssLimitMb).toBe(1024);
    const under = rssVerdict({ beforeBytes: 200 * mb, peakBytes: 220 * mb });
    expect(under.ok).toBe(true);
    expect(under.rssGrowthPct).toBe(10);
  });
});
