import { describe, expect, it } from 'vitest';
import { nextCronRun, parseCron, previousCronRun } from '../../src/server/services/jobs/scheduler-registry.js';

describe('scheduler cron in the site time zone (task 162)', () => {
  it('daily 02:30 Europe/Berlin runs once on the spring-forward day (gap shifts forward)', () => {
    // 2026-03-29 Berlin jumps 02:00 -> 03:00, so 02:30 does not exist.
    const run = nextCronRun('30 2 * * *', 'Europe/Berlin', Date.parse('2026-03-28T12:00:00Z'));
    expect(run).toBe('2026-03-29T01:30:00.000Z'); // 03:30 CEST, still that day, once
    // The next run is the following day, not a second run on the DST day.
    expect(nextCronRun('30 2 * * *', 'Europe/Berlin', Date.parse(run))).toBe('2026-03-30T00:30:00.000Z');
  });

  it('daily 02:30 Europe/Berlin runs once on the fall-back day (first occurrence only)', () => {
    // 2026-10-25 Berlin repeats 02:00-03:00; 02:30 happens at 00:30Z and 01:30Z.
    const run = nextCronRun('30 2 * * *', 'Europe/Berlin', Date.parse('2026-10-24T12:00:00Z'));
    expect(run).toBe('2026-10-25T00:30:00.000Z');
    expect(nextCronRun('30 2 * * *', 'Europe/Berlin', Date.parse(run))).toBe('2026-10-26T01:30:00.000Z');
    // Even asked from between the two occurrences, the second one is not a run.
    expect(nextCronRun('30 2 * * *', 'Europe/Berlin', Date.parse('2026-10-25T01:00:00Z'))).toBe(
      '2026-10-26T01:30:00.000Z'
    );
  });

  it('uses the site zone, not UTC or the server zone', () => {
    expect(nextCronRun('30 2 * * *', 'Asia/Kolkata', Date.parse('2026-01-01T00:00:00Z'))).toBe(
      '2026-01-01T21:00:00.000Z' // 2026-01-02 02:30 IST
    );
    expect(nextCronRun('0 9 * * 1', 'UTC', Date.parse('2026-01-01T00:00:00Z'))).toBe('2026-01-05T09:00:00.000Z');
  });

  it('previous run is the latest occurrence at or before now (catch-up basis)', () => {
    expect(previousCronRun('30 2 * * *', 'Europe/Berlin', Date.parse('2026-03-29T12:00:00Z'))).toBe(
      '2026-03-29T01:30:00.000Z'
    );
    expect(previousCronRun('30 2 * * *', 'Europe/Berlin', Date.parse('2026-10-25T02:00:00Z'))).toBe(
      '2026-10-25T00:30:00.000Z'
    );
  });

  it('supports steps, ranges and lists; rejects bad expressions', () => {
    expect(nextCronRun('*/15 * * * *', 'UTC', Date.parse('2026-01-01T00:07:00Z'))).toBe('2026-01-01T00:15:00.000Z');
    expect(nextCronRun('0 9-17/4 * * *', 'UTC', Date.parse('2026-01-01T10:00:00Z'))).toBe('2026-01-01T13:00:00.000Z');
    expect(nextCronRun('0 0 1,15 * *', 'UTC', Date.parse('2026-01-02T00:00:00Z'))).toBe('2026-01-15T00:00:00.000Z');
    for (const bad of ['', '* * * *', '61 * * * *', '0 24 * * *', '0 0 0 * *', '0 0 * 13 *', '0 0 * * 8', 'x * * * *', '*/0 * * * *']) {
      expect(() => parseCron(bad), bad).toThrow();
    }
  });

  it('an unknown zone falls back to UTC instead of throwing', () => {
    expect(nextCronRun('30 2 * * *', 'Mars/Olympus', Date.parse('2026-01-01T00:00:00Z'))).toBe(
      '2026-01-01T02:30:00.000Z'
    );
  });
});
