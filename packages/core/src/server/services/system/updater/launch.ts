/**
 * @module services/system/updater/launch.ts
 * @description Decides whether `mayo start` runs the server under the supervisor, and wires the real rollback to it.
 * Only npm package installs are supervised (they are the ones that can update in place). A git clone, development mode,
 * and the supervised child itself run the server directly, as before. `MAYO_SUPERVISOR=off` opts out.
 */

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { applyUpdate, defaultNpmRunner, isPackageInstall, readInstalledVersion, rollbackTo, type UpdateState } from './updater.js';
import { checkForRelease } from './service.js';
import { runSupervisor } from './supervisor.js';

export function shouldSupervise(siteDir: string, env: NodeJS.ProcessEnv = process.env, cliPath: string = fileURLToPath(import.meta.url)): boolean {
  if (env.MAYO_SUPERVISED === '1' || env.MAYO_SUPERVISOR === 'off' || env.NODE_ENV === 'development') return false;
  if (!cliPath.endsWith('.js')) return false; // running from TypeScript sources (tsx): a development setup
  return isPackageInstall(siteDir);
}

/** The database tools, opened only for the moment they are needed (the server is stopped while they run). */
async function withDatabase<T>(siteDir: string, work: (t: { db: ReturnType<typeof import('../../../db/client.js').getDatabase>; dbPath: string; backupsDir: string; logical: typeof import('../../db/logical-backup.js') }) => Promise<T>): Promise<T> {
  const [client, { getBackupsDir }, logical] = await Promise.all([
    import('../../../db/client.js'),
    import('../../db/backup-service.js'),
    import('../../db/logical-backup.js'),
  ]);
  const dbPath = process.env.DATABASE_PATH ?? join(siteDir, 'data', 'mayo.db');
  try {
    return await work({ db: client.getDatabase(dbPath), dbPath, backupsDir: getBackupsDir(siteDir), logical });
  } finally {
    client.closeDatabase();
  }
}

function databaseRestorer(siteDir: string): (fileName: string) => Promise<void> {
  return (fileName) =>
    withDatabase(siteDir, async (t) => void (await t.logical.restoreSiteBackup(t.db, { fileName, dbPath: t.dbPath, backupsDir: t.backupsDir })));
}

/** Restores the files of the failed update, and the database when that update migrated it. */
async function rollbackFailedUpdate(siteDir: string, state: UpdateState): Promise<void> {
  if (!state.snapshotId) throw new Error('no snapshot was recorded for this update');
  await rollbackTo({ siteDir, snapshotId: state.snapshotId, restoreDatabase: state.migrations ? databaseRestorer(siteDir) : null, runNpm: defaultNpmRunner });
}

/** An update asked for in the admin: checked again against the signed release, then installed with the server stopped. */
async function performRequestedUpdate(siteDir: string, state: UpdateState): Promise<void> {
  if (state.requested?.kind !== 'update') throw new Error('No update was requested.');
  const current = readInstalledVersion(siteDir);
  const check = await checkForRelease({ currentVersion: current });
  if (check.status === 'up-to-date') throw new Error('Mayo is already up to date.');
  if (check.manifest.version !== state.requested.version) {
    throw new Error(`A different release (${check.manifest.version}) is now the latest. Check for updates again.`);
  }
  await applyUpdate({
    siteDir,
    manifest: check.manifest,
    currentVersion: current,
    runNpm: defaultNpmRunner,
    backupDatabase: () =>
      withDatabase(siteDir, async (t) => {
        const backup = await t.logical.createSiteBackup(t.db, { backupsDir: t.backupsDir });
        return { fileName: backup.fileName };
      }),
  });
}

/** A rollback asked for in the admin, with the server stopped (so the database can be replaced safely). */
async function performRequestedRollback(siteDir: string, state: UpdateState): Promise<void> {
  if (state.requested?.kind !== 'rollback') throw new Error('No rollback was requested.');
  await rollbackTo({
    siteDir,
    snapshotId: state.requested.snapshotId,
    restoreDatabase: state.requested.restoreDatabase ? databaseRestorer(siteDir) : null,
    runNpm: defaultNpmRunner,
  });
}

/** Runs the server under the supervisor until it ends. Resolves with the exit code for `process.exit`. */
export function superviseStart(siteDir: string, childArgs: string[], cliPath: string = fileURLToPath(new URL('../../../cli.js', import.meta.url))): Promise<number> {
  const supervisor = runSupervisor({
    siteDir,
    cliPath,
    childArgs,
    rollback: (state) => rollbackFailedUpdate(siteDir, state),
    performUpdate: (state) => performRequestedUpdate(siteDir, state),
    performRollback: (state) => performRequestedRollback(siteDir, state),
  });
  const stop = () => void supervisor.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return supervisor.done.finally(() => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
}

