/**
 * @module config/version.ts
 * @description The installed mayocms version. Imports only paths, so any module can use it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_DIR } from './paths.js';

let cachedVersion: string | null = null;

/** Version of the installed mayocms package. */
export function getMayoVersion(): string {
  cachedVersion ??= (JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string }).version;
  return cachedVersion;
}
