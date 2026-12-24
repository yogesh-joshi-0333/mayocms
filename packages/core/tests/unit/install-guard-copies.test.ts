import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const state = vi.hoisted(() => ({ installed: false, running: false, dialect: 'postgres', restore: 0 }));
vi.mock('../../src/server/db/client.js', () => ({ detectDatabaseDialect: () => state.dialect }));
vi.mock('../../src/server/services/installer/setup-token.js', () => ({ isInstallRunning: () => state.running }));
vi.mock('../../src/server/services/installer/health-check.js', () => ({
  isSystemInstalled: () => state.installed,
  restoreInstalledMarker: () => Promise.resolve((state.restore += 1) > 0),
}));
const { installGuard } = await import('../../src/server/middleware/install-guard.js');

const visit = async () => {
  await installGuard()({ path: '/setup' } as Request, {} as Response, () => undefined);
  return state.restore;
};

describe('install guard with several copies of Mayo', () => {
  beforeEach(() => void Object.assign(state, { installed: false, running: false, dialect: 'postgres', restore: 0 }));

  it('asks the shared database whether another copy finished setup', async () => {
    expect(await visit()).toBe(1);
  });
  it('does not ask when installed, while installing, or with SQLite', async () => {
    for (const quiet of [{ installed: true }, { running: true }, { dialect: 'sqlite' }]) {
      Object.assign(state, { installed: false, running: false, dialect: 'postgres' }, quiet);
      expect(await visit(), JSON.stringify(quiet)).toBe(0);
    }
  });
});
