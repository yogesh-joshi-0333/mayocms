/**
 * @module services/system/updater/launch.ts
 * @description Decides whether `mayo start` runs the server under the supervisor, and wires the real rollback to it.
 * Only npm package installs are supervised (they are the ones that can update in place). A git clone, development mode,
 * and the supervised child itself run the server directly, as before. `MAYO_SUPERVISOR=off` opts out.
 */

import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isPackageInstall, rollbackTo, type UpdateState } from './updater.js';
import { runSupervisor } from './supervisor.js';

export function shouldSupervise(siteDir: string, env: NodeJS.ProcessEnv = process.env, cliPath: string = fileURLToPath(import.meta.url)): boolean {
  if (env.MAYO_SUPERVISED === '1' || env.MAYO_SUPERVISOR === 'off' || env.NODE_ENV === 'development') return false;
  if (!cliPath.endsWith('.js')) return false; // running from TypeScript sources (tsx): a development setup
  return isPackageInstall(siteDir);
}

/** Restores the files of the failed update, and the database when that update migrated it. */
async function rollbackFailedUpdate(siteDir: string, state: UpdateState): Promise<void> {
  if (!state.snapshotId) throw new Error('no snapshot was recorded for this update');
  const restoreDatabase = state.migrations
    ? async (fileName: string) => {
        const [{ getDatabase }, { getBackupsDir }, { restoreSiteBackup }] = await Promise.all([
          import('../../../db/client.js'),
          import('../../db/backup-service.js'),
          import('../../db/logical-backup.js'),
        ]);
        const dbPath = process.env.DATABASE_PATH ?? join(siteDir, 'data', 'mayo.db');
        await restoreSiteBackup(getDatabase(dbPath), { fileName, dbPath, backupsDir: getBackupsDir(siteDir) });
      }
    : null;
  await rollbackTo({ siteDir, snapshotId: state.snapshotId, restoreDatabase });
}

/** Runs the server under the supervisor until it ends. Resolves with the exit code for `process.exit`. */
export function superviseStart(siteDir: string, childArgs: string[], cliPath: string = fileURLToPath(new URL('../../../cli.js', import.meta.url))): Promise<number> {
  const supervisor = runSupervisor({
    siteDir,
    cliPath,
    childArgs,
    rollback: (state) => rollbackFailedUpdate(siteDir, state),
  });
  const stop = () => void supervisor.stop();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return supervisor.done.finally(() => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
}

