#!/usr/bin/env node
// Runs the whole test suite on PostgreSQL or MySQL / MariaDB: `npm run test:postgres` / `npm run test:mysql`.
// DATABASE_URL picks the server (default: the CI service). Its user needs CREATE DATABASE: every test file
// gets its own `fs_*` database next to it (tests/setup/server-database.ts). Extra arguments go to vitest.
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULTS = {
  postgres: 'postgres://mayo:mayo_test_password@127.0.0.1:5432/mayo_test',
  mysql: 'mysql://root:mayo_root_password@127.0.0.1:3306/mayo_test',
};
const [client, ...args] = process.argv.slice(2);
if (!(client in DEFAULTS)) {
  console.error('usage: node scripts/test-db.mjs <postgres|mysql> [vitest args]');
  process.exit(2);
}
const url = process.env.DATABASE_URL || DEFAULTS[client];
if (client === 'postgres' ? !/^postgres(ql)?:/.test(url) : !/^(mysql|mariadb):/.test(url)) {
  console.error(`DATABASE_URL is not a ${client} URL.`);
  process.exit(2);
}
const env = {
  ...process.env,
  DATABASE_CLIENT: client,
  DATABASE_URL: url,
  MAYO_EXPERIMENTAL_POSTGRES: '1',
  MAYO_EXPERIMENTAL_MYSQL: '1',
};
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const r = spawnSync(npm, ['test', '--workspace=packages/core', '--', ...args], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(r.status ?? 1);
