/**
 * Starts Vitest from the on-disk spelling of this folder.
 *
 * Windows paths are case-insensitive but Node's module cache is not: when a terminal (VS Code, some
 * shells) is in `c:\...` while the files are `C:\...`, Vitest loads itself twice and every test file
 * fails with "Vitest failed to find the current suite". On macOS and Linux this changes nothing.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync.native(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(join(root, 'package.json'));
const cli = join(dirname(realpathSync.native(require.resolve('vitest/package.json'))), 'vitest.mjs');

const result = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
