import { describe, expect, it } from 'vitest';
import { evaluateCronHeartbeat } from '../../src/server/services/jobs/cron-heartbeat.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');

describe('cron heartbeat clock sanity (task 163)', () => {
  it('a heartbeat stamped far in the future is stale, not fresh forever', () => {
    const status = evaluateCronHeartbeat({ at: new Date(NOW + 7 * 86_400_000).toISOString(), ok: true }, NOW);
    expect(status.status).toBe('stale');
    expect(status.ageSeconds).toBeNull();
    expect(status.lastRunAt).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
  });

  it('a small clock skew still reads fresh', () => {
    const status = evaluateCronHeartbeat({ at: new Date(NOW + 60_000).toISOString(), ok: true }, NOW);
    expect(status.status).toBe('fresh');
    expect(status.ageSeconds).toBe(0);
  });
});
