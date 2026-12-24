import { describe, it, expect } from 'vitest';
import { resolveProcessMode } from '../../src/server/process-mode.js';

describe('resolveProcessMode', () => {
  it('runs everything by default', () => {
    expect(resolveProcessMode({})).toEqual({ http: true, background: true });
  });
  it('JOBS_DISABLED makes a web-only node', () => {
    expect(resolveProcessMode({ JOBS_DISABLED: '1' })).toEqual({ http: true, background: false });
  });
  it('WORKER_ONLY makes a worker without HTTP', () => {
    expect(resolveProcessMode({ WORKER_ONLY: 'true' })).toEqual({ http: false, background: true });
  });
  it('treats 0 and empty as off', () => {
    expect(resolveProcessMode({ WORKER_ONLY: '0', JOBS_DISABLED: '' })).toEqual({ http: true, background: true });
  });
  it('refuses both together', () => {
    expect(() => resolveProcessMode({ WORKER_ONLY: '1', JOBS_DISABLED: '1' })).toThrow(/cannot both/);
  });
});
