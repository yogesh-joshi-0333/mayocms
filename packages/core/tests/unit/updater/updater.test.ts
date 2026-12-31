import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { UpdateError, type ReleaseManifest } from '../../../src/server/services/system/updater/manifest.js';
import {
  applyUpdate,
  listSnapshots,
  markHealthy,
  readUpdateState,
  recoverInterruptedUpdate,
  requestUpdate,
  rollbackTo,
  type NpmRunner,
} from '../../../src/server/services/system/updater/updater.js';

const INTEGRITY_NEW = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
const INTEGRITY_OLD = `sha512-${Buffer.alloc(64, 3).toString('base64')}`;
const manifest = (over: Partial<ReleaseManifest> = {}): ReleaseManifest => ({
  version: '0.2.0', publishedAt: '2026-12-20T00:00:00.000Z', notes: '', minNode: '22.0.0', integrity: INTEGRITY_NEW,
  migrations: false, keyId: 'k', signature: 's'.repeat(88), ...over,
});

let site: string;
const readJson = (rel: string) => JSON.parse(readFileSync(join(site, rel), 'utf8'));

/** A package-install site folder at version 0.1.0. */
function makeSite(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mayo-updater-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'my-site', dependencies: { mayocms: '0.1.0' } }));
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ packages: {
    'node_modules/mayocms': { version: '0.1.0', integrity: INTEGRITY_OLD }, 'node_modules/dep': { version: '1.0.0' },
  } }));
  // another package of the site, which a new Mayo release can upgrade along with itself (scan C5)
  mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
  mkdirSync(join(dir, 'node_modules', 'mayocms', 'dist'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'mayocms', 'package.json'), JSON.stringify({ name: 'mayocms', version: '0.1.0' }));
  writeFileSync(join(dir, 'node_modules', 'mayocms', 'dist', 'app.js'), 'OLD CODE');
  mkdirSync(join(dir, 'data'), { recursive: true });
  return dir;
}

/** What `npm install mayocms@x` does to the folder, without the network. */
const fakeNpm = (opts: { integrity?: string; fail?: boolean; versionOnDisk?: string; restoreFails?: boolean; rebuildFails?: boolean } = {}): NpmRunner & { calls: string[][] } => {
  const calls: string[][] = [];
  const run: NpmRunner = async (args, cwd) => {
    calls.push(args);
    if (args[0] === 'rebuild') return { code: opts.rebuildFails ? 1 : 0, output: 'rebuilt' };
    const target = args.find((a) => a.startsWith('mayocms@'));
    if (!target) {
      // `npm install` with no package: make node_modules match the lock file again (what a rollback asks for)
      if (opts.restoreFails) return { code: 1, output: 'npm ERR! offline' };
      const lock = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> };
      const dep = lock.packages['node_modules/dep'];
      if (dep) writeFileSync(join(cwd, 'node_modules', 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: dep.version }));
      return { code: 0, output: 'up to date' };
    }
    const version = target.slice('mayocms@'.length);
    if (opts.fail) {
      writeFileSync(join(cwd, 'node_modules', 'mayocms', 'dist', 'app.js'), 'HALF INSTALLED');
      writeFileSync(join(cwd, 'node_modules', 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '2.0.0' }));
      return { code: 1, output: 'npm ERR! network' };
    }
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'my-site', dependencies: { mayocms: version } }));
    writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify({ packages: {
      'node_modules/mayocms': { version, integrity: opts.integrity ?? INTEGRITY_NEW }, 'node_modules/dep': { version: '2.0.0' },
    } }));
    writeFileSync(join(cwd, 'node_modules', 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '2.0.0' }));
    writeFileSync(join(cwd, 'node_modules', 'mayocms', 'package.json'), JSON.stringify({ name: 'mayocms', version: opts.versionOnDisk ?? version }));
    writeFileSync(join(cwd, 'node_modules', 'mayocms', 'dist', 'app.js'), 'NEW CODE');
    return { code: 0, output: 'added 1 package' };
  };
  return Object.assign(run, { calls });
};
/** A database backup that really is on disk, where the backup service keeps them. */
const backup = async () => {
  mkdirSync(join(site, 'data', 'backups'), { recursive: true });
  writeFileSync(join(site, 'data', 'backups', 'backup-1.json'), 'db');
  return { fileName: 'backup-1.json' };
};

beforeEach(() => {
  site = makeSite();
});
afterEach(() => rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

describe('applyUpdate', () => {
  it('installs the new version, keeps a snapshot, and waits for the health check', async () => {
    const npm = fakeNpm();
    const result = await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: npm, backupDatabase: backup });
    expect(result.restartRequired).toBe(true);
    expect(readJson('node_modules/mayocms/package.json').version).toBe('0.2.0');
    // Install scripts run only after the package was checked against the signed release, never during the install.
    expect(npm.calls[0]).toEqual(['install', 'mayocms@0.2.0', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund']);
    expect(npm.calls[1]![0]).toBe('rebuild');
    const state = readUpdateState(site);
    expect(state).toMatchObject({ status: 'pending-health', from: '0.1.0', to: '0.2.0' });
    expect(state.deadline).toBeGreaterThan(Date.now());
    const [snap] = listSnapshots(site);
    expect(snap).toMatchObject({ from: '0.1.0', databaseBackup: 'backup-1.json' });
    expect(readFileSync(join(site, 'data', 'updates', snap!.id, 'node_modules-mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
  });

  it('puts the old version back when npm fails half way', async () => {
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm({ fail: true }), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' });
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
    expect(readJson('package.json').dependencies.mayocms).toBe('0.1.0');
    expect(readJson('node_modules/dep/package.json').version).toBe('1.0.0'); // scan C5
    expect(readUpdateState(site).status).toBe('rolled-back');
  });

  it('rolls back when the installed package is not the signed one', async () => {
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm({ integrity: INTEGRITY_OLD }), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' });
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
  });

  it('builds nothing when the installed package is not the signed one', async () => {
    const npm = fakeNpm({ integrity: INTEGRITY_OLD });
    await expect(applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: npm, backupDatabase: backup })).rejects.toMatchObject({ code: 'ROLLED_BACK' });
    expect(npm.calls.some((c) => c[0] === 'rebuild')).toBe(false);
  });

  it('rolls back when the native packages cannot be built', async () => {
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm({ rebuildFails: true }), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' });
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
  });

  it('rolls back when npm installed a different version than asked for', async () => {
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm({ versionOnDisk: '9.9.9' }), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'ROLLED_BACK' });
  });

  it('does not start without a database backup', async () => {
    const npm = fakeNpm();
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: npm, backupDatabase: async () => { throw new Error('disk full'); } }),
    ).rejects.toMatchObject({ code: 'BACKUP_FAILED' });
    expect(npm.calls).toHaveLength(0);
    expect(readJson('node_modules/mayocms/package.json').version).toBe('0.1.0');
  });

  it('refuses a site that is not an npm package install (a git clone, a workspace link)', async () => {
    rmSync(join(site, 'node_modules', 'mayocms'), { recursive: true });
    const real = mkdtempSync(join(tmpdir(), 'mayo-real-'));
    writeFileSync(join(real, 'package.json'), JSON.stringify({ name: 'mayocms', version: '0.1.0' }));
    symlinkSync(real, join(site, 'node_modules', 'mayocms'), 'junction');
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'NOT_A_PACKAGE_INSTALL' });
    rmSync(real, { recursive: true, force: true });
  });

  it('refuses a second update while one is running', async () => {
    let release!: () => void;
    const slow: NpmRunner = (args, cwd) => args[0] === 'rebuild' ? fakeNpm()(args, cwd) : new Promise((res) => { release = () => void fakeNpm()(args, cwd).then(res); });
    const first = applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: slow, backupDatabase: backup });
    await new Promise((r) => setTimeout(r, 100));
    await expect(
      applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup }),
    ).rejects.toMatchObject({ code: 'BUSY' });
    release();
    await first;
    // and the lock is gone afterwards
    await applyUpdate({ siteDir: site, manifest: manifest({ version: '0.3.0' }), currentVersion: '0.2.0', runNpm: fakeNpm(), backupDatabase: backup });
  });

  it('keeps only the last two snapshots', async () => {
    let current = '0.1.0';
    for (const v of ['0.2.0', '0.3.0', '0.4.0']) {
      await applyUpdate({ siteDir: site, manifest: manifest({ version: v }), currentVersion: current, runNpm: fakeNpm(), backupDatabase: backup, now: () => Date.now() + Number(v.split('.')[1]) * 1000 });
      markHealthy(site, v);
      current = v;
    }
    expect(listSnapshots(site)).toHaveLength(2);
    expect(listSnapshots(site).map((s) => s.from)).toEqual(['0.3.0', '0.2.0']);
  });
});

describe('markHealthy', () => {
  it('confirms the update only when the running version is the new one', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    expect(markHealthy(site, '0.1.0')).toBe(false);
    expect(readUpdateState(site).status).toBe('pending-health');
    expect(markHealthy(site, '0.2.0')).toBe(true);
    expect(readUpdateState(site).status).toBe('healthy');
    expect(markHealthy(site, '0.2.0')).toBe(false);
  });
});

describe('rollbackTo', () => {
  it('restores files and the database after a successful update', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    markHealthy(site, '0.2.0');
    const restored: string[] = [];
    const [snap] = listSnapshots(site);
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: async (f) => void restored.push(f) });
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
    expect(readJson('package.json').dependencies.mayocms).toBe('0.1.0');
    expect(restored).toEqual(['backup-1.json']);
    expect(readUpdateState(site)).toMatchObject({ status: 'rolled-back', to: '0.1.0' });
  });

  it('checks the database backup still exists before it puts any old file back (scan A8)', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    markHealthy(site, '0.2.0');
    rmSync(join(site, 'data', 'backups', 'backup-1.json'));
    const restored: string[] = [];
    const [snap] = listSnapshots(site);
    await expect(rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: async (f) => void restored.push(f) })).rejects.toMatchObject({ code: 'BACKUP_MISSING' });
    // nothing changed: still the new code, the database untouched, and the snapshot kept for a files-only rollback
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('NEW CODE');
    expect(restored).toEqual([]);
    expect(listSnapshots(site).map((s) => s.id)).toContain(snap!.id);
    expect(existsSync(join(site, 'data', 'updates', 'lock'))).toBe(false);
    // and the admin request is refused at once, instead of failing later with the server stopped
    const { requestRollback } = await import('../../../src/server/services/system/updater/updater.js');
    expect(() => requestRollback(site, snap!.id, true)).toThrow(expect.objectContaining({ code: 'BACKUP_MISSING' }));
    expect(() => requestRollback(site, snap!.id, false)).not.toThrow();
  });

  it('backup pruning keeps the backups that update snapshots need (scan A8)', async () => {
    const { pruneOldBackups } = await import('../../../src/server/services/db/backup-service.js');
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: async () => {
      mkdirSync(join(site, 'data', 'backups'), { recursive: true });
      writeFileSync(join(site, 'data', 'backups', 'mayo-backup-2026-01-01.db'), 'db');
      utimesSync(join(site, 'data', 'backups', 'mayo-backup-2026-01-01.db'), new Date('2026-01-01'), new Date('2026-01-01'));
      return { fileName: 'mayo-backup-2026-01-01.db' };
    } });
    for (let i = 2; i <= 4; i++) writeFileSync(join(site, 'data', 'backups', `mayo-backup-2026-01-0${i}.db`), 'db');
    pruneOldBackups(join(site, 'data', 'backups'), 2);
    const left = readdirSync(join(site, 'data', 'backups')).sort();
    expect(left).toContain('mayo-backup-2026-01-01.db');
    expect(left).toHaveLength(3);
  });

  it('can roll back files only, keeping the newer database', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    const restored: string[] = [];
    const [snap] = listSnapshots(site);
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: null });
    expect(restored).toEqual([]);
    expect(readJson('node_modules/mayocms/package.json').version).toBe('0.1.0');
  });

  it('puts back the other packages the update changed, not only Mayo (scan C5)', async () => {
    const npm = fakeNpm();
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: npm, backupDatabase: backup });
    expect(readJson('node_modules/dep/package.json').version).toBe('2.0.0');
    const [snap] = listSnapshots(site);
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: null, runNpm: npm });
    expect(readJson('node_modules/dep/package.json').version).toBe('1.0.0');
    expect(npm.calls.at(-1)).toEqual(['install', '--prefer-offline', '--no-audit', '--no-fund']);
    expect(readUpdateState(site)).toMatchObject({ status: 'rolled-back', to: '0.1.0' });
  });

  it('says what to run when the other packages cannot be put back (scan C5)', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    const [snap] = listSnapshots(site);
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: null, runNpm: fakeNpm({ restoreFails: true }) });
    expect(readJson('node_modules/mayocms/package.json').version).toBe('0.1.0');
    const state = readUpdateState(site);
    expect(state.status).toBe('rolled-back');
    expect(state.message).toMatch(/npm install/);
    expect(state.history.map((h) => h.event)).toContain('packages-not-restored');
  });

  it('rejects a snapshot id that is not one of ours (path tricks)', async () => {
    for (const id of ['../x', '..\\x', '/etc', 'nope', '0.1.0-1/../..']) {
      await expect(rollbackTo({ siteDir: site, snapshotId: id, restoreDatabase: null })).rejects.toMatchObject({ code: 'NO_SNAPSHOT' });
    }
  });

  it('leaves no half-swapped folders behind', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    const [snap] = listSnapshots(site);
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: null });
    expect(readdirSync(join(site, 'node_modules')).sort()).toEqual(['dep', 'mayocms']);
    expect(existsSync(join(site, 'data', 'updates', 'lock'))).toBe(false);
  });
});

describe('defaultNpmRunner', () => {
  it('starts the real npm without a shell, on every operating system', async () => {
    const { defaultNpmRunner } = await import('../../../src/server/services/system/updater/updater.js');
    const result = await defaultNpmRunner(['--version'], site);
    expect(result.code).toBe(0);
    expect(result.output.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('requests (what the admin screen leaves for the supervisor)', () => {
  it('records an update request and refuses a second one', async () => {
    const { requestUpdate } = await import('../../../src/server/services/system/updater/updater.js');
    requestUpdate(site, '0.2.0');
    expect(readUpdateState(site)).toMatchObject({ status: 'update-requested', requested: { kind: 'update', version: '0.2.0' } });
    expect(() => requestUpdate(site, '0.2.0')).toThrow(/already/i);
  });

  it('records a rollback request only for a snapshot that exists', async () => {
    const { requestRollback } = await import('../../../src/server/services/system/updater/updater.js');
    expect(() => requestRollback(site, '../x', true)).toThrow(UpdateError);
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    markHealthy(site, '0.2.0');
    const [snap] = listSnapshots(site);
    requestRollback(site, snap!.id, false);
    expect(readUpdateState(site)).toMatchObject({ status: 'rollback-requested', requested: { kind: 'rollback', snapshotId: snap!.id, restoreDatabase: false } });
  });

  it('refuses requests while an update is installing or waiting for its health check', async () => {
    const { requestUpdate } = await import('../../../src/server/services/system/updater/updater.js');
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    expect(readUpdateState(site).status).toBe('pending-health');
    expect(() => requestUpdate(site, '0.3.0')).toThrow(/already/i);
  });

  it('clears a request that could not start, with the reason, and allows a new one', async () => {
    const { requestUpdate, clearRequest } = await import('../../../src/server/services/system/updater/updater.js');
    requestUpdate(site, '0.2.0');
    clearRequest(site, 'The database backup failed.');
    expect(readUpdateState(site)).toMatchObject({ status: 'idle', message: 'The database backup failed.' });
    expect(readUpdateState(site).requested).toBeUndefined();
    requestUpdate(site, '0.2.0');
  });

  it('reads the installed version from disk', async () => {
    const { readInstalledVersion } = await import('../../../src/server/services/system/updater/updater.js');
    expect(readInstalledVersion(site)).toBe('0.1.0');
  });
});

describe('an update or rollback cut off by a power cut (scan C2)', () => {
  /** The pid of a process that has already ended, as a lock left by a crashed run would hold. */
  const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid!;
  const statePath = () => join(site, 'data', 'updates', 'state.json');
  const leaveDeadLock = () => writeFileSync(join(site, 'data', 'updates', 'lock'), JSON.stringify({ pid: deadPid(), at: Date.now() }));

  /** Runs an update and freezes the folder as it was in the middle of npm install, as if the power went out then. */
  async function crashDuringInstall(): Promise<void> {
    let frozen = '';
    const npm: NpmRunner = async (args, cwd) => {
      frozen = readFileSync(statePath(), 'utf8');
      return fakeNpm()(args, cwd);
    };
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: npm, backupDatabase: backup });
    writeFileSync(statePath(), frozen);
    writeFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'HALF INSTALLED');
    leaveDeadLock();
  }

  it('a new update can be asked for after an install that never finished, and the old files are back', async () => {
    await crashDuringInstall();
    expect(readUpdateState(site).status).toBe('installing');
    requestUpdate(site, '0.2.0');
    expect(readUpdateState(site)).toMatchObject({ status: 'update-requested' });
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
    expect(readJson('package.json').dependencies.mayocms).toBe('0.1.0');
    expect(readUpdateState(site).history.some((h) => h.event === 'install-interrupted')).toBe(true);
  });

  it('finishes a files-only rollback that was cut off, even when the package folder was mid-swap', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    markHealthy(site, '0.2.0');
    const [snap] = listSnapshots(site);
    let frozen = '';
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: async () => { frozen = readFileSync(statePath(), 'utf8'); } });
    writeFileSync(statePath(), JSON.stringify({ ...JSON.parse(frozen), migrations: false }));
    // the power went out between the two renames: the package folder is gone, the new copy is still aside
    const pkg = join(site, 'node_modules', 'mayocms');
    const aside = join(site, 'node_modules', `mayocms.restore-${deadPid()}-${Date.now()}`);
    renameSync(pkg, aside);
    leaveDeadLock();

    expect(recoverInterruptedUpdate(site)).toBe(true);
    expect(readUpdateState(site)).toMatchObject({ status: 'rolled-back', to: '0.1.0' });
    expect(readFileSync(join(pkg, 'dist', 'app.js'), 'utf8')).toBe('OLD CODE');
    expect(existsSync(aside)).toBe(false);
    requestUpdate(site, '0.2.0');
  });

  it('says so when a rollback that was replacing the database was cut off', async () => {
    await applyUpdate({ siteDir: site, manifest: manifest(), currentVersion: '0.1.0', runNpm: fakeNpm(), backupDatabase: backup });
    const [snap] = listSnapshots(site);
    let frozen = '';
    await rollbackTo({ siteDir: site, snapshotId: snap!.id, restoreDatabase: async () => { frozen = readFileSync(statePath(), 'utf8'); } });
    writeFileSync(statePath(), JSON.stringify({ ...JSON.parse(frozen), requested: { kind: 'rollback', snapshotId: snap!.id, restoreDatabase: true } }));
    leaveDeadLock();
    expect(recoverInterruptedUpdate(site)).toBe(true);
    expect(readUpdateState(site)).toMatchObject({ status: 'failed', message: expect.stringMatching(/database/) });
    requestUpdate(site, '0.2.0');
  });

  it('leaves a run alone while its process is still alive', async () => {
    await crashDuringInstall();
    writeFileSync(join(site, 'data', 'updates', 'lock'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    expect(recoverInterruptedUpdate(site)).toBe(false);
    expect(() => requestUpdate(site, '0.2.0')).toThrow(/already/i);
    expect(readFileSync(join(site, 'node_modules', 'mayocms', 'dist', 'app.js'), 'utf8')).toBe('HALF INSTALLED');
  });
});
