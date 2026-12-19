import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getMayoVersion } from '../../../src/server/config/version.js';
import { getUpdateNotice, resetUpdateNoticeCache } from '../../../src/server/services/system/updater/notice.js';
import { UpdateError, type ReleaseManifest } from '../../../src/server/services/system/updater/manifest.js';

let site: string;
const current = getMayoVersion();
const manifest = { version: '99.0.0', notes: 'Faster.' } as ReleaseManifest;
const npm = (latest: string | null, updateAvailable: boolean) => async () => ({ current, latest, updateAvailable, ...(latest ? {} : { note: 'not published' }) });
beforeEach(() => {
  site = mkdtempSync(join(tmpdir(), 'mayo-notice-'));
  resetUpdateNoticeCache();
});
afterEach(() => rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

describe('getUpdateNotice', () => {
  it('announces a newer signed release with its notes', async () => {
    const n = await getUpdateNotice(site, { checkRelease: async () => ({ status: 'available', current, manifest }), checkNpm: npm(null, false) });
    expect(n).toMatchObject({ updateAvailable: true, latest: '99.0.0', notes: 'Faster.', source: 'release', canUpdateInPlace: false, supervised: false });
  });

  it('says nothing when the signed feed says up to date, even if npm is ahead', async () => {
    const n = await getUpdateNotice(site, { checkRelease: async () => ({ status: 'up-to-date', current }), checkNpm: npm('99.0.0', true) });
    expect(n.updateAvailable).toBe(false);
  });

  it('falls back to npm while the signed feed is unreachable', async () => {
    const n = await getUpdateNotice(site, { checkRelease: async () => { throw new UpdateError('UNREACHABLE', 'x'); }, checkNpm: npm('99.0.0', true) });
    expect(n).toMatchObject({ updateAvailable: true, latest: '99.0.0', source: 'npm' });
  });

  it('never falls back to npm after a bad signature; it reports the problem', async () => {
    const n = await getUpdateNotice(site, { checkRelease: async () => { throw new UpdateError('BAD_SIGNATURE', 'not signed'); }, checkNpm: npm('99.0.0', true) });
    expect(n).toMatchObject({ updateAvailable: false, note: 'not signed' });
  });

  it('caches the answer', async () => {
    let calls = 0;
    const deps = { checkRelease: async () => { calls++; return { status: 'up-to-date' as const, current }; }, checkNpm: npm(null, false) };
    await getUpdateNotice(site, deps);
    await getUpdateNotice(site, deps);
    expect(calls).toBe(1);
    await getUpdateNotice(site, { ...deps, now: () => Date.now() + 7 * 3600_000 });
    expect(calls).toBe(2);
  });

  it('tells an admin when the last update was rolled back', async () => {
    mkdirSync(join(site, 'data', 'updates'), { recursive: true });
    writeFileSync(join(site, 'data', 'updates', 'state.json'), JSON.stringify({ status: 'rolled-back', from: '0.1.0', to: '0.2.0', message: 'npm install failed', history: [] }));
    const n = await getUpdateNotice(site, { checkRelease: async () => ({ status: 'up-to-date', current }), checkNpm: npm(null, false) });
    expect(n.lastUpdate).toEqual({ status: 'rolled-back', from: '0.1.0', to: '0.2.0', message: 'npm install failed' });
  });

  it('reports supervision from the environment', async () => {
    const n = await getUpdateNotice(site, { checkRelease: async () => ({ status: 'up-to-date', current }), checkNpm: npm(null, false), env: { MAYO_SUPERVISED: '1' } as NodeJS.ProcessEnv });
    expect(n.supervised).toBe(true);
  });
});
