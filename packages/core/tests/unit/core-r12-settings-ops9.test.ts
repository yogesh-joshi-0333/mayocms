import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getPausedJobTypes,
  pauseJobType,
  resumeJobType,
  MAX_PAUSED_JOB_TYPES,
} from '../../src/server/services/jobs/job-type-pause.js';
import {
  parseJobStaleMinutes,
  parseJobWorkerConcurrency,
} from '../../src/server/services/jobs/worker-settings.js';

// Round 12 settings/ops9: per-type job pause (R10/R11 leftover) and worker
// concurrency / stale-job threshold as owner settings (fixed numbers before).
describe('core r12 settings/ops9 (unit)', () => {
  it('worker setting parsers fall back to today\u2019s behaviour on corrupt values', () => {
    expect(parseJobWorkerConcurrency(undefined)).toBe(1);
    expect(parseJobWorkerConcurrency('4')).toBe(4);
    expect(parseJobWorkerConcurrency('8')).toBe(8);
    expect(parseJobWorkerConcurrency('0')).toBe(1);
    expect(parseJobWorkerConcurrency('99')).toBe(1);
    expect(parseJobWorkerConcurrency('junk')).toBe(1);
    expect(parseJobStaleMinutes(undefined)).toBe(15);
    expect(parseJobStaleMinutes('5')).toBe(5);
    expect(parseJobStaleMinutes('60')).toBe(60);
    expect(parseJobStaleMinutes('7')).toBe(15);
    expect(parseJobStaleMinutes('0')).toBe(15);
  });

  it('paused types round-trip, dedupe, validate and fail open on a corrupt file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r12-'));
    try {
      expect(getPausedJobTypes(dir)).toEqual({ types: [], corrupt: false });
      pauseJobType(dir, 'webhook:deliver', '  receiver down  ', () => 1_700_000_000_000);
      pauseJobType(dir, 'media:resize', '', () => 1_700_000_060_000);
      // Pausing again updates the reason but keeps the original since.
      pauseJobType(dir, 'webhook:deliver', 'still down', () => 1_700_000_120_000);
      const state = getPausedJobTypes(dir);
      expect(state.corrupt).toBe(false);
      expect(state.types).toHaveLength(2);
      expect(state.types[0]).toMatchObject({ type: 'webhook:deliver', reason: 'still down' });
      expect(state.types[0]!.since).toBe(new Date(1_700_000_000_000).toISOString());
      expect(() => pauseJobType(dir, 'bad type!')).toThrow(/job type/i);
      expect(() => pauseJobType(dir, '')).toThrow(/job type/i);
      expect(resumeJobType(dir, 'webhook:deliver')).toBe(true);
      expect(resumeJobType(dir, 'webhook:deliver')).toBe(false);
      expect(getPausedJobTypes(dir).types.map((t) => t.type)).toEqual(['media:resize']);

      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'jobs-paused-types.json'), '{not json');
      expect(getPausedJobTypes(dir)).toEqual({ types: [], corrupt: true });
      // A corrupt file never blocks pausing afresh.
      pauseJobType(dir, 'mail:send');
      expect(getPausedJobTypes(dir).types.map((t) => t.type)).toEqual(['mail:send']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('paused types are capped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-r12-cap-'));
    try {
      for (let i = 0; i < MAX_PAUSED_JOB_TYPES; i += 1) pauseJobType(dir, `type:${i}`);
      expect(() => pauseJobType(dir, 'type:one-too-many')).toThrow(/at most/i);
      // Re-pausing an already listed type still works at the cap.
      expect(() => pauseJobType(dir, 'type:0', 'again')).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
