/**
 * @module services/system/updater/updater.ts
 * @description The update engine: snapshot, install, verify, and roll back. It never talks to the network itself (the
 * caller hands in a checked manifest and an npm runner), so every step is testable and every failure path restores the
 * previous version. See docs/planning/implementation/self-update-design.md.
 *
 * State lives in `<site>/data/updates/`: `state.json` (what is happening), `lock` (one update at a time) and one folder
 * per snapshot. Writes are atomic (temp file, then rename).
 */

import { spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { UpdateError, type ReleaseManifest } from './manifest.js';

export type UpdateStatus =
  | 'idle'
  | 'update-requested'
  | 'rollback-requested'
  | 'installing'
  | 'pending-health'
  | 'healthy'
  | 'rolling-back'
  | 'rolled-back'
  | 'failed';

/** What the admin screen asked for. The supervisor carries it out with the server stopped. */
export type UpdateRequest = { kind: 'update'; version: string } | { kind: 'rollback'; snapshotId: string; restoreDatabase: boolean };

export interface UpdateState {
  status: UpdateStatus;
  from?: string;
  to?: string;
  snapshotId?: string;
  startedAt?: number;
  /** Epoch ms by which the new version must report healthy, or it is rolled back. */
  deadline?: number;
  migrations?: boolean;
  message?: string;
  requested?: UpdateRequest;
  history: Array<{ at: number; event: string; detail?: string }>;
}

export interface SnapshotInfo {
  id: string;
  from: string;
  createdAt: number;
  databaseBackup: string | null;
}

export type NpmRunner = (args: string[], cwd: string) => Promise<{ code: number; output: string }>;

export const HEALTH_DEADLINE_MS = 120_000;
const KEEP_SNAPSHOTS = 2;
const LOCK_STALE_MS = 30 * 60 * 1000;
const MIN_FREE_BYTES = 200 * 1024 * 1024;
const SNAPSHOT_ID = /^\d+\.\d+\.\d+-\d{10,16}$/;
const PKG_DIR = ['node_modules', 'mayocms'] as const;

const updatesDir = (siteDir: string) => join(siteDir, 'data', 'updates');
const stateFile = (siteDir: string) => join(updatesDir(siteDir), 'state.json');
const lockFile = (siteDir: string) => join(updatesDir(siteDir), 'lock');
const snapshotDir = (siteDir: string, id: string) => join(updatesDir(siteDir), id);
/** Where the backup service keeps database backups (`getBackupsDir` in services/db/backup-service.ts). */
const backupsDir = (siteDir: string) => join(siteDir, 'data', 'backups');

/** A rollback that restores the database must find its backup before it changes anything (scan A8). */
function assertDatabaseBackupKept(siteDir: string, snapshot: SnapshotInfo): void {
  const name = snapshot.databaseBackup;
  if (!name) return; // nothing to restore: the update had no backup, so the rollback keeps the database
  if (basename(name) !== name || !existsSync(join(backupsDir(siteDir), name))) {
    throw new UpdateError(
      'BACKUP_MISSING',
      `The database backup from before that update (${basename(name)}) is no longer in data/backups. Restore it there first, or roll back the files only.`,
    );
  }
}

// ---- state -----------------------------------------------------------------------------------------------------------

export function readUpdateState(siteDir: string): UpdateState {
  try {
    const raw = JSON.parse(readFileSync(stateFile(siteDir), 'utf8')) as Partial<UpdateState>;
    if (raw && typeof raw.status === 'string') return { ...raw, status: raw.status, history: Array.isArray(raw.history) ? raw.history : [] };
  } catch {
    // missing or damaged: nothing is in progress that we can trust
  }
  return { status: 'idle', history: [] };
}

function writeUpdateState(siteDir: string, patch: Partial<UpdateState> & { event?: string; detail?: string }, now: () => number): UpdateState {
  const current = readUpdateState(siteDir);
  const { event, detail, ...fields } = patch;
  const next: UpdateState = { ...current, ...fields };
  if (event) next.history = [...current.history, { at: now(), event, ...(detail ? { detail } : {}) }].slice(-50);
  mkdirSync(updatesDir(siteDir), { recursive: true });
  const tmp = `${stateFile(siteDir)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2));
  renameSync(tmp, stateFile(siteDir));
  return next;
}

// ---- lock ------------------------------------------------------------------------------------------------------------

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Takes the single update lock, or throws BUSY. A lock left by a dead process or older than 30 minutes is taken over. */
function acquireLock(siteDir: string, now: () => number): () => void {
  mkdirSync(updatesDir(siteDir), { recursive: true });
  const file = lockFile(siteDir);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, at: now() }));
      closeSync(fd);
      return () => {
        try {
          unlinkSync(file);
        } catch {
          // already gone
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const held = JSON.parse(readFileSync(file, 'utf8')) as { pid?: number; at?: number };
        stale = now() - Number(held.at ?? 0) > LOCK_STALE_MS || (Number(held.pid) !== process.pid && !processAlive(Number(held.pid)));
      } catch {
        stale = true;
      }
      if (!stale) throw new UpdateError('BUSY', 'Another update or rollback is already running.');
      unlinkSync(file);
    }
  }
  throw new UpdateError('BUSY', 'Another update or rollback is already running.');
}

// ---- snapshots -------------------------------------------------------------------------------------------------------

export function listSnapshots(siteDir: string): SnapshotInfo[] {
  const dir = updatesDir(siteDir);
  if (!existsSync(dir)) return [];
  const found: SnapshotInfo[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SNAPSHOT_ID.test(entry.name)) continue;
    try {
      const meta = JSON.parse(readFileSync(join(dir, entry.name, 'meta.json'), 'utf8')) as SnapshotInfo;
      if (meta.id === entry.name) found.push(meta);
    } catch {
      // an incomplete snapshot is never offered for rollback
    }
  }
  return found.sort((a, b) => b.createdAt - a.createdAt);
}

function createSnapshot(siteDir: string, from: string, databaseBackup: string | null, now: () => number): SnapshotInfo {
  const createdAt = now();
  const id = `${from}-${createdAt}`;
  const dir = snapshotDir(siteDir, id);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(siteDir, 'package.json'), join(dir, 'package.json'));
  if (existsSync(join(siteDir, 'package-lock.json'))) copyFileSync(join(siteDir, 'package-lock.json'), join(dir, 'package-lock.json'));
  cpSync(join(siteDir, ...PKG_DIR), join(dir, 'node_modules-mayocms'), { recursive: true, verbatimSymlinks: true });
  const meta: SnapshotInfo = { id, from, createdAt, databaseBackup };
  // meta.json is written last: a snapshot without it is incomplete and is ignored.
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  return meta;
}

function pruneSnapshots(siteDir: string): void {
  for (const old of listSnapshots(siteDir).slice(KEEP_SNAPSHOTS)) {
    rmSync(snapshotDir(siteDir, old.id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Puts the files of a snapshot back. The package folder is swapped by renames so a crash never leaves it half written. */
function restoreSnapshotFiles(siteDir: string, id: string): void {
  const dir = snapshotDir(siteDir, id);
  const target = join(siteDir, ...PKG_DIR);
  const stamp = `${process.pid}-${Date.now()}`;
  const incoming = `${target}.restore-${stamp}`;
  const outgoing = `${target}.replaced-${stamp}`;
  cpSync(join(dir, 'node_modules-mayocms'), incoming, { recursive: true, verbatimSymlinks: true });
  if (existsSync(target)) renameSync(target, outgoing);
  renameSync(incoming, target);
  rmSync(outgoing, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  copyFileSync(join(dir, 'package.json'), join(siteDir, 'package.json'));
  if (existsSync(join(dir, 'package-lock.json'))) copyFileSync(join(dir, 'package-lock.json'), join(siteDir, 'package-lock.json'));
}

/** Packages with a native part that need their install script after an update (the list `create-mayo` allows too). */
const NATIVE_PACKAGES = ['better-sqlite3', 'argon2'];

/** What npm is asked to do after a rollback: make `node_modules` match the restored lock file again. */
const RESTORE_PACKAGES_ARGS = ['install', '--prefer-offline', '--no-audit', '--no-fund'];

/**
 * `npm install mayocms@x` can also upgrade, add or remove the other packages of the site; the snapshot only holds
 * Mayo's own folder and the lock file. After those are back, npm puts the rest back from the lock (from its cache
 * when it can). Returns a message for the owner when that did not work, or null (scan C5).
 */
async function restoreOtherPackages(siteDir: string, runNpm: NpmRunner | undefined): Promise<string | null> {
  if (!runNpm) return null;
  const hint = 'Mayo was put back, but the other packages the update changed may still be the new versions: run npm install in the site folder.';
  try {
    const result = await runNpm(RESTORE_PACKAGES_ARGS, siteDir);
    return result.code === 0 ? null : hint;
  } catch {
    return hint;
  }
}

// ---- preflight -------------------------------------------------------------------------------------------------------

/** Only an npm package install can be updated here: not a git clone, not a workspace link. */
function assertPackageInstall(siteDir: string): void {
  const notPackage = new UpdateError(
    'NOT_A_PACKAGE_INSTALL',
    'One-click updates work for sites installed with create-mayo. A site run from a git clone is updated with git pull.',
  );
  try {
    const pkgDir = join(siteDir, ...PKG_DIR);
    if (lstatSync(pkgDir).isSymbolicLink() || !lstatSync(pkgDir).isDirectory()) throw notPackage;
    const site = JSON.parse(readFileSync(join(siteDir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    if (!site.dependencies || !('mayocms' in site.dependencies)) throw notPackage;
  } catch (err) {
    throw err instanceof UpdateError ? err : notPackage;
  }
}

/** True when this folder is an npm package install that can be updated in place. */
export function isPackageInstall(siteDir: string): boolean {
  try {
    assertPackageInstall(siteDir);
    return true;
  } catch {
    return false;
  }
}

function assertDiskSpace(siteDir: string): void {
  try {
    const s = statfsSync(siteDir);
    if (Number(s.bavail) * Number(s.bsize) < MIN_FREE_BYTES) {
      throw new UpdateError('INSTALL_FAILED', 'There is not enough free disk space to update safely (about 200 MB are needed).');
    }
  } catch (err) {
    if (err instanceof UpdateError) throw err; // statfs missing on this platform: skip the check
  }
}

/** The version installed in this folder, read from disk (a long-running process may have started on an older one). */
export function readInstalledVersion(siteDir: string): string {
  return installedPackage(siteDir).version;
}

function installedPackage(siteDir: string): { version: string; integrity: string | null } {
  const version = String((JSON.parse(readFileSync(join(siteDir, ...PKG_DIR, 'package.json'), 'utf8')) as { version?: unknown }).version ?? '');
  let integrity: string | null = null;
  try {
    const lock = JSON.parse(readFileSync(join(siteDir, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { integrity?: string }> };
    integrity = lock.packages?.['node_modules/mayocms']?.integrity ?? null;
  } catch {
    integrity = null;
  }
  return { version, integrity };
}

// ---- apply -----------------------------------------------------------------------------------------------------------

export interface ApplyOptions {
  siteDir: string;
  /** Already passed checkManifestForInstall. */
  manifest: ReleaseManifest;
  currentVersion: string;
  runNpm: NpmRunner;
  /** Backs up the database; returns the backup file name. Throwing stops the update before anything changes. */
  backupDatabase: () => Promise<{ fileName: string } | null>;
  now?: () => number;
}

export async function applyUpdate(options: ApplyOptions): Promise<{ restartRequired: true; snapshotId: string }> {
  const { siteDir, manifest, currentVersion, runNpm } = options;
  const now = options.now ?? Date.now;
  assertPackageInstall(siteDir);
  const release = acquireLock(siteDir, now);
  try {
    assertDiskSpace(siteDir);
    let databaseBackup: string | null = null;
    try {
      databaseBackup = (await options.backupDatabase())?.fileName ?? null;
    } catch {
      throw new UpdateError('BACKUP_FAILED', 'The database backup failed, so nothing was changed.');
    }
    const snapshot = createSnapshot(siteDir, currentVersion, databaseBackup, now);
    writeUpdateState(siteDir, {
      status: 'installing', from: currentVersion, to: manifest.version, snapshotId: snapshot.id, startedAt: now(),
      migrations: manifest.migrations, message: undefined, event: 'install-started', detail: manifest.version,
    }, now);

    /** `npmRan` is false when npm never started, so it changed no package and none needs putting back. */
    const fail = async (detail: string, npmRan = true): Promise<never> => {
      let restored = true;
      try {
        restoreSnapshotFiles(siteDir, snapshot.id);
      } catch {
        restored = false;
      }
      const packagesHint = restored && npmRan ? await restoreOtherPackages(siteDir, runNpm) : null;
      writeUpdateState(siteDir, { status: restored ? 'rolled-back' : 'failed', message: detail, event: restored ? 'install-rolled-back' : 'rollback-failed', detail }, now);
      if (packagesHint) writeUpdateState(siteDir, { message: `${detail}. ${packagesHint}`, event: 'packages-not-restored' }, now);
      throw new UpdateError(restored ? 'ROLLED_BACK' : 'ROLLBACK_FAILED', restored
        ? `The update failed (${detail}). The previous version was put back.${packagesHint ? ` ${packagesHint}` : ''}`
        : `The update failed (${detail}) and the previous version could not be restored automatically. Restore snapshot ${snapshot.id} from data/updates.`);
    };

    let result: { code: number; output: string };
    try {
      // No install scripts yet: the package is checked against the signed release first, and only then built.
      result = await runNpm(['install', `mayocms@${manifest.version}`, '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund'], siteDir);
    } catch {
      return await fail('npm could not be started', false);
    }
    if (result.code !== 0) return await fail('npm install failed');
    let installed: { version: string; integrity: string | null };
    try {
      installed = installedPackage(siteDir);
    } catch {
      return await fail('the installed package could not be read');
    }
    if (installed.version !== manifest.version) return await fail(`npm installed ${installed.version || 'nothing'} instead of ${manifest.version}`);
    if (installed.integrity !== manifest.integrity) return await fail('the installed package does not match the signed release');
    // The signed package is in place: now build the native parts that the site needs (the same two a new site allows).
    try {
      const built = await runNpm(['rebuild', ...NATIVE_PACKAGES, '--no-audit', '--no-fund'], siteDir);
      if (built.code !== 0) return await fail('the native packages could not be built');
    } catch {
      return await fail('the native packages could not be built');
    }

    writeUpdateState(siteDir, {
      status: 'pending-health', deadline: now() + HEALTH_DEADLINE_MS, event: 'installed', detail: manifest.version, requested: undefined,
    }, now);
    pruneSnapshots(siteDir);
    return { restartRequired: true, snapshotId: snapshot.id };
  } finally {
    release();
  }
}

/** The new version calls this once it is serving requests. Returns true only when it confirmed a pending update. */
export function markHealthy(siteDir: string, runningVersion: string, now: () => number = Date.now): boolean {
  const state = readUpdateState(siteDir);
  if (state.status !== 'pending-health' || state.to !== runningVersion) return false;
  writeUpdateState(siteDir, { status: 'healthy', deadline: undefined, message: undefined, event: 'healthy', detail: runningVersion }, now);
  return true;
}

// ---- rollback --------------------------------------------------------------------------------------------------------

export interface RollbackOptions {
  siteDir: string;
  snapshotId: string;
  /** Restores the database backup taken before the update. Null keeps the current database (files only). */
  restoreDatabase: ((fileName: string) => Promise<void>) | null;
  /** Puts back the other packages the update changed (scan C5). Without it only Mayo's own folder is restored. */
  runNpm?: NpmRunner;
  now?: () => number;
}

export async function rollbackTo(options: RollbackOptions): Promise<void> {
  const { siteDir, snapshotId } = options;
  const now = options.now ?? Date.now;
  const snapshot = SNAPSHOT_ID.test(snapshotId) ? listSnapshots(siteDir).find((s) => s.id === snapshotId) : undefined;
  if (!snapshot) throw new UpdateError('NO_SNAPSHOT', 'That earlier version is no longer available.');
  if (options.restoreDatabase) assertDatabaseBackupKept(siteDir, snapshot);
  const release = acquireLock(siteDir, now);
  try {
    writeUpdateState(siteDir, { status: 'rolling-back', event: 'rollback-started', detail: snapshot.id }, now);
    try {
      restoreSnapshotFiles(siteDir, snapshot.id);
      if (options.restoreDatabase && snapshot.databaseBackup) await options.restoreDatabase(snapshot.databaseBackup);
    } catch {
      writeUpdateState(siteDir, { status: 'failed', message: 'rollback failed', event: 'rollback-failed', detail: snapshot.id }, now);
      throw new UpdateError('ROLLBACK_FAILED', `The rollback did not finish. Snapshot ${snapshot.id} is kept in data/updates.`);
    }
    const packagesHint = await restoreOtherPackages(siteDir, options.runNpm);
    writeUpdateState(siteDir, { status: 'rolled-back', to: snapshot.from, deadline: undefined, message: undefined, event: 'rolled-back', detail: snapshot.id }, now);
    if (packagesHint) writeUpdateState(siteDir, { message: packagesHint, event: 'packages-not-restored' }, now);
  } finally {
    release();
  }
}

// ---- npm -------------------------------------------------------------------------------------------------------------

/** Finds npm's JavaScript entry next to this Node.js, so npm runs without a shell on every OS. */
function resolveNpmCli(): string | null {
  const execPath = process.env.npm_execpath;
  if (execPath && /npm-cli\.js$/.test(execPath) && existsSync(execPath)) return execPath;
  const bin = dirname(process.execPath);
  for (const candidate of [
    join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Runs the real npm with an argument array (never a shell string), in `cwd`, with a time limit and capped output. */
export const defaultNpmRunner: NpmRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    const cli = resolveNpmCli();
    if (!cli) {
      reject(new Error('npm was not found next to this Node.js'));
      return;
    }
    const child = spawn(process.execPath, [cli, ...args], { cwd, shell: false, windowsHide: true, env: { ...process.env, npm_config_loglevel: 'error' } });
    let output = '';
    const keep = (chunk: Buffer) => {
      if (output.length < 200_000) output += chunk.toString('utf8');
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), 10 * 60 * 1000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });

/** Marks an update as failed for good (a rollback that did not work), so nothing retries it in a loop. */
export function markUpdateFailed(siteDir: string, message: string, now: () => number = Date.now): void {
  writeUpdateState(siteDir, { status: 'failed', message, deadline: undefined, event: 'failed', detail: message }, now);
}

// ---- recovery after a crash or power cut (scan C2) ---------------------------------------------------------------

const INTERRUPTED_STATES: UpdateStatus[] = ['installing', 'rolling-back'];

/** Removes the temporary folders a file swap leaves when the process dies in the middle of it. */
function removeSwapLeftovers(siteDir: string): void {
  const parent = join(siteDir, PKG_DIR[0]);
  const prefix = `${PKG_DIR[1]}.`;
  let names: string[] = [];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(prefix) && /^(restore|replaced)-\d+-\d+$/.test(name.slice(prefix.length))) {
      rmSync(join(parent, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

/** The snapshot a rollback was putting back: the detail of its last `rollback-started` event. */
function rollbackSnapshotId(state: UpdateState): string | undefined {
  for (let i = state.history.length - 1; i >= 0; i--) {
    if (state.history[i]!.event === 'rollback-started') return state.history[i]!.detail;
  }
  return undefined;
}

/**
 * An update or rollback whose process died (power cut, kill, crash) leaves the state at `installing` or `rolling-back`
 * and the package folder possibly half written. Nobody else holds the lock then, so this puts the snapshot files back
 * and ends the state, which lets the next update start. Returns true when it found and ended such a run.
 */
export function recoverInterruptedUpdate(siteDir: string, now: () => number = Date.now): boolean {
  if (!INTERRUPTED_STATES.includes(readUpdateState(siteDir).status)) return false;
  let release: () => void;
  try {
    release = acquireLock(siteDir, now);
  } catch (err) {
    if (err instanceof UpdateError && err.code === 'BUSY') return false; // it is still running
    throw err;
  }
  try {
    const state = readUpdateState(siteDir);
    if (!INTERRUPTED_STATES.includes(state.status)) return false;
    const installing = state.status === 'installing';
    const what = installing ? `The update to ${state.to ?? 'a new version'}` : 'The rollback';
    const snapshotId = installing ? state.snapshotId : rollbackSnapshotId(state);
    const snapshot = snapshotId && SNAPSHOT_ID.test(snapshotId) ? listSnapshots(siteDir).find((s) => s.id === snapshotId) : undefined;
    removeSwapLeftovers(siteDir);
    const failed = (message: string) => {
      writeUpdateState(siteDir, { status: 'failed', deadline: undefined, requested: undefined, message, event: 'interrupted', detail: message }, now);
      return true;
    };
    if (!snapshot) return failed(`${what} was interrupted and its saved copy is missing. Reinstall Mayo with npm install.`);
    try {
      restoreSnapshotFiles(siteDir, snapshot.id);
    } catch {
      return failed(`${what} was interrupted and the previous version could not be restored automatically. Restore snapshot ${snapshot.id} from data/updates.`);
    }
    if (installing) {
      const message = `${what} was interrupted (Mayo stopped during it). The previous version was put back.`;
      writeUpdateState(siteDir, { status: 'rolled-back', deadline: undefined, requested: undefined, message, event: 'install-interrupted', detail: snapshot.id }, now);
      return true;
    }
    // A rollback may also have been replacing the database; only a new rollback can say whether that finished.
    const withDatabase = state.requested?.kind === 'rollback' ? state.requested.restoreDatabase : state.migrations === true;
    if (withDatabase && snapshot.databaseBackup) {
      return failed(`The rollback was interrupted. The files of ${snapshot.from} were put back, but the database may not have been restored: ask for the rollback again.`);
    }
    writeUpdateState(siteDir, {
      status: 'rolled-back', to: snapshot.from, deadline: undefined, requested: undefined,
      message: `The rollback was interrupted (Mayo stopped during it). It was finished: ${snapshot.from} is back.`,
      event: 'rollback-interrupted', detail: snapshot.id,
    }, now);
    return true;
  } finally {
    release();
  }
}

// ---- requests from the admin screen ----------------------------------------------------------------------------------

const BUSY_STATES: UpdateStatus[] = ['update-requested', 'rollback-requested', 'installing', 'pending-health', 'rolling-back'];

function assertIdle(siteDir: string): void {
  recoverInterruptedUpdate(siteDir);
  if (BUSY_STATES.includes(readUpdateState(siteDir).status)) {
    throw new UpdateError('BUSY', 'An update or rollback is already in progress.');
  }
}

/** Asks for an update to `version`. Nothing changes yet: the supervisor stops the server and does it. */
export function requestUpdate(siteDir: string, version: string, now: () => number = Date.now): void {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new UpdateError('BAD_REQUEST', 'That version is not valid.');
  assertIdle(siteDir);
  writeUpdateState(siteDir, { status: 'update-requested', requested: { kind: 'update', version }, message: undefined, event: 'update-requested', detail: version }, now);
}

/** Asks to go back to a saved version (optionally with the database from before that update). */
export function requestRollback(siteDir: string, snapshotId: string, restoreDatabase: boolean, now: () => number = Date.now): void {
  const snapshot = SNAPSHOT_ID.test(snapshotId) ? listSnapshots(siteDir).find((snap) => snap.id === snapshotId) : undefined;
  if (!snapshot) throw new UpdateError('NO_SNAPSHOT', 'That earlier version is no longer available.');
  if (restoreDatabase) assertDatabaseBackupKept(siteDir, snapshot);
  assertIdle(siteDir);
  writeUpdateState(siteDir, { status: 'rollback-requested', requested: { kind: 'rollback', snapshotId, restoreDatabase }, message: undefined, event: 'rollback-requested', detail: snapshotId }, now);
}

/** Drops a request that could not start, and says why. A request must never repeat in a loop. */
export function clearRequest(siteDir: string, message: string, now: () => number = Date.now): void {
  writeUpdateState(siteDir, { status: 'idle', requested: undefined, message, event: 'request-failed', detail: message }, now);
}
