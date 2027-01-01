import { afterEach, describe, expect, it } from 'vitest';
import {
  getJobRetryPolicy,
  jobBackoffMs,
  JobValidationError,
  setJobRetryPolicy,
} from '../../src/server/services/jobs/job-queue.js';

afterEach(() => {
  setJobRetryPolicy('wave3:retry', []);
});

describe('job retry policy registration (task 161)', () => {
  it('refuses a job type the queue itself would refuse, instead of storing an unreachable policy', () => {
    expect(() => setJobRetryPolicy('bad type!', [1000])).toThrow(JobValidationError);
    expect(() => setJobRetryPolicy('', [1000])).toThrow(JobValidationError);
    expect(getJobRetryPolicy('bad type!')).toBeNull();
  });

  it('a nonsense attempt number still gives a real wait, never NaN or zero from the default backoff', () => {
    setJobRetryPolicy('wave3:retry', [5_000, 7_000]);
    expect(jobBackoffMs('wave3:retry', 0)).toBe(5_000);
    expect(jobBackoffMs('wave3:retry', Number.NaN)).toBe(5_000);
    expect(jobBackoffMs('wave3:plain', 0)).toBe(2_000);
    expect(jobBackoffMs('wave3:plain', -3)).toBe(2_000);
    expect(jobBackoffMs('wave3:plain', Number.NaN)).toBe(2_000);
    expect(jobBackoffMs('wave3:plain', 2.9)).toBe(4_000);
  });
});
