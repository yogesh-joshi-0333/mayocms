import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shouldSupervise } from '../../../src/server/services/system/updater/launch.js';

let site: string;
const JS = 'C:/x/node_modules/mayocms/dist/server/cli.js';
const installed = () => {
  writeFileSync(join(site, 'package.json'), JSON.stringify({ dependencies: { mayocms: '0.1.0' } }));
  mkdirSync(join(site, 'node_modules', 'mayocms'), { recursive: true });
  writeFileSync(join(site, 'node_modules', 'mayocms', 'package.json'), '{}');
};
beforeEach(() => void (site = mkdtempSync(join(tmpdir(), 'mayo-launch-'))));
afterEach(() => rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

describe('shouldSupervise', () => {
  it('supervises an installed site', () => {
    installed();
    expect(shouldSupervise(site, {} as NodeJS.ProcessEnv, JS)).toBe(true);
  });

  it('leaves a git clone or a bare folder alone', () => {
    expect(shouldSupervise(site, {} as NodeJS.ProcessEnv, JS)).toBe(false);
  });

  it('does not supervise the supervised child itself (no loop), development, or an opt-out', () => {
    installed();
    expect(shouldSupervise(site, { MAYO_SUPERVISED: '1' } as NodeJS.ProcessEnv, JS)).toBe(false);
    expect(shouldSupervise(site, { NODE_ENV: 'development' } as NodeJS.ProcessEnv, JS)).toBe(false);
    expect(shouldSupervise(site, { MAYO_SUPERVISOR: 'off' } as NodeJS.ProcessEnv, JS)).toBe(false);
  });

  it('does not supervise when running from TypeScript sources', () => {
    installed();
    expect(shouldSupervise(site, {} as NodeJS.ProcessEnv, 'C:/repo/src/server/cli.ts')).toBe(false);
  });
});
