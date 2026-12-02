/**
 * @module services/installer/health-check.ts
 * @description Audits host Node.js version, directory write permissions, and installation lock state.
 *
 * Related: TASK-104, FR-INST-001, modules/visual-installer.md
 */

import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getSiteDir } from '../../config/paths.js';

export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  experimentalPostgres: boolean;
  experimentalMysql: boolean;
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

function isNodeVersionSupported(versionString: string): boolean {
  const cleaned = versionString.replace(/^v/, '');
  const [majorStr = '0', minorStr = '0'] = cleaned.split('.');
  const major = Number.parseInt(majorStr, 10);
  const minor = Number.parseInt(minorStr, 10);

  if (major > 26) return true;
  if (major === 26 && minor >= 13) return true; // keep in sync with package.json "engines"
  return false;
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
  const dataDir = join(baseDir, 'data');
  const uploadsDir = join(baseDir, 'uploads');

  return {
    isInstalled: isSystemInstalled(baseDir),
    nodeVersion: process.version,
    isNodeSupported: isNodeVersionSupported(process.version),
    experimentalPostgres: process.env.MAYO_EXPERIMENTAL_POSTGRES === '1',
    experimentalMysql: process.env.MAYO_EXPERIMENTAL_MYSQL === '1',
    permissions: {
      dataDirectoryWritable: isDirectoryWritable(dataDir),
      uploadsDirectoryWritable: isDirectoryWritable(uploadsDir),
    },
  };
}
