#!/usr/bin/env node
// Runs the same checks as .github/workflows/ci.yml on this machine, for when GitHub Actions is unavailable.
// The full suite runs on PostgreSQL when CI_POSTGRES_URL is set and on MySQL / MariaDB when CI_MYSQL_URL is set
// (their users need CREATE DATABASE: every test file makes its own database next to the URL's)
// (set DATABASE_SWITCH_MYSQL_URL as well to include the db:switch round trip to MySQL).
// CI_E2E=1 adds the Playwright browser tests (needs `npx playwright install chromium` once).
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const steps = [
  ['lint', npm, ['run', 'lint']],
  ['build', npm, ['run', 'build'], () => rmSync(join(root, 'packages', 'core', 'dist'), { recursive: true, force: true })],
  ['typecheck', npm, ['run', 'typecheck']],
  ['test', npm, ['test']],
  ['coverage', npm, ['run', 'test:coverage']],
  ['install (create-mayo)', process.execPath, [join('scripts', 'e2e-install.mjs')]],
  ['audit', npm, ['audit', '--omit=dev', '--audit-level=high']],
];

if (process.env.CI_E2E === '1') steps.push(['e2e (playwright)', npm, ['run', 'test:e2e']]);

const pgUrl = process.env.CI_POSTGRES_URL;
if (pgUrl?.startsWith('postgres')) {
  steps.push([
    'postgres',
    process.execPath,
    [join('scripts', 'test-db.mjs'), 'postgres'],
    () => Object.assign(process.env, { DATABASE_URL: pgUrl }),
  ]);
}

const mysqlUrl = process.env.CI_MYSQL_URL;
if (mysqlUrl && /^(mysql|mariadb):/.test(mysqlUrl)) {
  steps.push([
    'mysql',
    process.execPath,
    [join('scripts', 'test-db.mjs'), 'mysql'],
    () => Object.assign(process.env, { DATABASE_URL: mysqlUrl }),
  ]);
}

const results = [];
for (const [name, cmd, args, before] of steps) {
  console.log(`\n=== ${name} ===`);
  before?.();
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  results.push([name, r.status === 0]);
  if (r.status !== 0) break;
}

console.log('\n=== summary ===');
for (const [name, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
if (!pgUrl) console.log('SKIP  postgres (set CI_POSTGRES_URL=postgres://... to run it)');
if (!mysqlUrl) console.log('SKIP  mysql (set CI_MYSQL_URL=mysql://... to run it)');
if (process.env.CI_E2E !== '1') console.log('SKIP  e2e (set CI_E2E=1 to run the Playwright browser tests)');
process.exit(results.every(([, ok]) => ok) && results.length === steps.length ? 0 : 1);
