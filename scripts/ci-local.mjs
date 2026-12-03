#!/usr/bin/env node
// Runs the same checks as .github/workflows/ci.yml on this machine, for when GitHub Actions is unavailable.
// The PostgreSQL suite runs only when CI_POSTGRES_URL points at an empty PostgreSQL database,
// the MySQL suites only when CI_MYSQL_URL points at an empty MySQL / MariaDB database (its user needs
// CREATE DATABASE: the model-builder suite makes its own)
// (set DATABASE_SWITCH_MYSQL_URL as well to include the db:switch round trip).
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
    npm,
    ['test', '--workspace=packages/core', '--', 'tests/integration/postgres-smoke.test.ts', 'tests/integration/model-builder.test.ts', 'tests/integration/no-code-routes.test.ts'],
    () => Object.assign(process.env, { DATABASE_CLIENT: 'postgres', DATABASE_URL: pgUrl, MAYO_EXPERIMENTAL_POSTGRES: '1' }),
  ]);
}

const mysqlUrl = process.env.CI_MYSQL_URL;
if (mysqlUrl && /^(mysql|mariadb):/.test(mysqlUrl)) {
  steps.push([
    'mysql',
    npm,
    ['test', '--workspace=packages/core', '--', '--no-file-parallelism', 'tests/integration/mysql-smoke.test.ts', 'tests/integration/shared-state.test.ts', 'tests/integration/db-switch.test.ts', 'tests/integration/model-builder.test.ts', 'tests/integration/no-code-routes.test.ts'],
    () => Object.assign(process.env, { DATABASE_CLIENT: 'mysql', DATABASE_URL: mysqlUrl, MAYO_EXPERIMENTAL_MYSQL: '1' }),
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
if (!pgUrl) console.log('SKIP  postgres (set CI_POSTGRES_URL=postgres://... to an empty database to run it)');
if (process.env.CI_E2E !== '1') console.log('SKIP  e2e (set CI_E2E=1 to run the Playwright browser tests)');
if (!mysqlUrl) console.log('SKIP  mysql (set CI_MYSQL_URL=mysql://... to an empty database to run it)');
process.exit(results.every(([, ok]) => ok) && results.length === steps.length ? 0 : 1);
