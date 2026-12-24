/**
 * @module services/installer/health-check.ts
 * @description Audits host Node.js version, directory write permissions, and installation lock state.
 *
 * Related: TASK-104, FR-INST-001, modules/visual-installer.md
 */

import { accessSync, constants, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir, getUploadsDir } from '../../config/paths.js';
import { detectDatabaseDialect, getDatabase, schemaFor } from '../../db/client.js';
import { execGet } from '../../db/async-adapter.js';
import { eq } from 'drizzle-orm';

export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  experimentalPostgres: boolean;
  experimentalMysql: boolean;
  /** The database server the environment already names; the wizard then has nothing to ask. */
  configuredDatabase: 'postgres' | 'mysql' | null;
  permissions: {
    dataDirectoryWritable: boolean;
    uploadsDirectoryWritable: boolean;
  };
}

export function getLockFilePath(baseDir: string = getSiteDir()): string {
  return join(baseDir, 'data', 'installed.lock');
}

export function isSystemInstalled(baseDir: string = getSiteDir()): boolean {
  return existsSync(getLockFilePath(baseDir));
}

/**
 * The "installed" marker is a file, but the real record is the database: on a host whose disk is wiped on every
 * start (serverless functions) the file is gone while a Postgres or MySQL database still holds the site, and the
 * setup wizard would open again. When the marker is missing but the database already has a super-admin, write the
 * marker back. A database that does not exist yet, or has no admin, leaves the site "not installed".
 */
export async function restoreInstalledMarker(baseDir: string = getSiteDir(), dbPath?: string): Promise<boolean> {
  if (isSystemInstalled(baseDir)) return false;
  const dialect = detectDatabaseDialect();
  const file = dbPath ?? process.env.DATABASE_PATH ?? join(baseDir, 'data', 'mayo.db');
  // A SQLite file that is not there yet is a fresh site: do not create an empty one just to look.
  if (dialect === 'sqlite' && !existsSync(file)) return false;
  try {
    const { db } = getDatabase(file);
    const { users } = schemaFor(db);
    const admin = await execGet(db.select({ id: users.id }).from(users).where(eq(users.roleId, 'super-admin')).limit(1));
    if (!admin) return false;
  } catch {
    return false; // no tables yet, or the database cannot be reached: not installed as far as we can tell
  }
  mkdirSync(join(baseDir, 'data'), { recursive: true });
  writeFileSync(getLockFilePath(baseDir), JSON.stringify({ installedAt: new Date().toISOString(), version: '1.0.0', restoredFromDatabase: true }, null, 2));
  return true;
}

function isNodeVersionSupported(versionString: string): boolean {
  const cleaned = versionString.replace(/^v/, '');
  const [majorStr = '0', minorStr = '0'] = cleaned.split('.');
  const major = Number.parseInt(majorStr, 10);
  const minor = Number.parseInt(minorStr, 10);

  // The two LTS lines; keep in sync with package.json "engines".
  return (major === 24 && minor >= 11) || (major === 26 && minor >= 13);
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    if (!existsSync(dirPath)) {
      mkdirSync(dirPath, { recursive: true });
    }
    accessSync(dirPath, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function checkSystemHealth(baseDir: string = getSiteDir()): SystemHealthReport {
  const dialect = detectDatabaseDialect();
  const dataDir = join(baseDir, 'data');
  const uploadsDir = getUploadsDir(baseDir);

  return {
    isInstalled: isSystemInstalled(baseDir),
    nodeVersion: process.version,
    isNodeSupported: isNodeVersionSupported(process.version),
    experimentalPostgres: process.env.MAYO_EXPERIMENTAL_POSTGRES === '1',
    experimentalMysql: process.env.MAYO_EXPERIMENTAL_MYSQL === '1',
    configuredDatabase: dialect === 'sqlite' ? null : dialect,
    permissions: {
      dataDirectoryWritable: isDirectoryWritable(dataDir),
      uploadsDirectoryWritable: isDirectoryWritable(uploadsDir),
    },
  };
}
