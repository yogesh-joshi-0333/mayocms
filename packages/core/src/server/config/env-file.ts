/**
 * @module config/env-file.ts
 * @description Updates keys in the site's `.env` file, keeping every other line as it is.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Sets (string) or removes (null) the given keys in `<siteDir>/.env`, creating the file if needed. */
export function updateEnvFile(siteDir: string, changes: Record<string, string | null>): void {
  const envPath = join(siteDir, '.env');
  const lines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const kept = lines.filter((line) => !Object.keys(changes).some((key) => line.startsWith(`${key}=`)));
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === '') kept.pop();
  for (const [key, value] of Object.entries(changes)) if (value !== null) kept.push(`${key}=${value}`);
  writeFileSync(envPath, `${kept.join('\n')}\n`, 'utf8');
}
