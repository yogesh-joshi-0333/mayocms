import { describe, expect, it } from 'vitest';
import { classifyThemeBuildExit } from '../../src/server/services/themes/astro-theme-builder.js';

const base = { code: 1, signal: null, stderr: '', timedOut: false, timeoutMs: 120_000, memoryMb: 512 };

describe('classifyThemeBuildExit', () => {
  it('maps a system SIGKILL to THEME_BUILD_MEMORY with 507', () => {
    const err = classifyThemeBuildExit({ ...base, code: null, signal: 'SIGKILL' });
    expect(err.code).toBe('THEME_BUILD_MEMORY');
    expect(err.httpStatus).toBe(507);
    expect(err.message).toContain('THEME_BUILD_MEMORY_MB');
  });

  it.each([
    'JavaScript heap out of memory',
    'Fatal process out of memory: Zone',
    'allocation failed - JavaScript heap',
  ])('maps stderr %j to THEME_BUILD_MEMORY with 507', (stderr) => {
    const err = classifyThemeBuildExit({ ...base, stderr });
    expect(err.code).toBe('THEME_BUILD_MEMORY');
    expect(err.httpStatus).toBe(507);
  });

  it.each(['SIGABRT', 'SIGTRAP'])('maps %s (V8 zone OOM abort) to THEME_BUILD_MEMORY', (signal) => {
    const err = classifyThemeBuildExit({ ...base, code: null, signal });
    expect(err.code).toBe('THEME_BUILD_MEMORY');
    expect(err.httpStatus).toBe(507);
  });

  it('maps our own timeout kill to THEME_BUILD_TIMEOUT with 504, not memory', () => {
    const err = classifyThemeBuildExit({ ...base, code: null, signal: 'SIGKILL', timedOut: true });
    expect(err.code).toBe('THEME_BUILD_TIMEOUT');
    expect(err.httpStatus).toBe(504);
  });

  it('maps a plain non-zero exit to THEME_BUILD_FAILED with 422', () => {
    const err = classifyThemeBuildExit({ ...base, code: 1, stderr: 'SyntaxError: bad theme' });
    expect(err.code).toBe('THEME_BUILD_FAILED');
    expect(err.httpStatus).toBe(422);
  });
});
