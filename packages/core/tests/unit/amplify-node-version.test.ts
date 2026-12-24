import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSystemHealth } from '../../src/server/services/installer/health-check.js';

const real = process.version;
const dir = mkdtempSync(join(tmpdir(), 'mayo-node-'));
const supported = (version: string) => {
  Object.defineProperty(process, 'version', { value: version, configurable: true });
  return checkSystemHealth(dir).isNodeSupported;
};

describe('Node version check', () => {
  afterEach(() => {
    Object.defineProperty(process, 'version', { value: real, configurable: true });
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  it('accepts Node 24 only on AWS Amplify', () => {
    vi.stubEnv('AMPLIFY_APP_NAME', '');
    expect(supported('v24.24.0')).toBe(false);
    expect(supported('v26.13.0')).toBe(true);
    vi.stubEnv('AMPLIFY_APP_NAME', 'mayo');
    expect(supported('v24.24.0')).toBe(true);
    expect(supported('v22.0.0')).toBe(false);
  });
});
