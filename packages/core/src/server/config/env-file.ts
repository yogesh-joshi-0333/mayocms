/**
 * @module config/env-file.ts
 * @description Updates keys in the site's `.env` file, keeping every other line as it is.
 */

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Sets (string) or removes (null) the given keys in `<siteDir>/.env`, creating the file if needed. */
export function updateEnvFile(siteDir: string, changes: Record<string, string | null>): void {
  const envPath = join(siteDir, '.env');
  const lines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const kept = lines.filter((line) => !Object.keys(changes).some((key) => line.startsWith(`${key}=`)));
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
  for (const [key, value] of Object.entries(changes)) if (value !== null) kept.push(`${key}=${value}`);
  // It holds the secret key and the database password: readable by this user only (no effect on Windows).
  writeFileSync(envPath, `${kept.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(envPath, 0o600); // `mode` above only applies to a new file
  } catch {
    // a file owned by someone else, or a file system without permissions
  }
}
