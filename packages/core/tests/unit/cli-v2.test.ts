import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/server/cli.js';
import { getMayoVersion } from '../../src/server/config/version.js';

describe('CLI v2 (#37)', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('--version prints the installed version', async () => {
    expect(await runCli(['--version'])).toBe(`mayo ${getMayoVersion()}`);
  });

  it('<command> --help prints only that command and has no side effects', async () => {
    const out = await runCli(['db:status', '--help']);
    expect(out).toContain('db:status');
    expect(out).not.toContain('backup:list');
    expect(await runCli(['backup:restore', '--help'])).toContain('backup:restore <fileName>');
    expect(await runCli(['nope', '--help'])).toContain("No help for 'nope'");
  });

  it('doctor reports checks as JSON and sets exit code 3 only on failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-doctor-'));
    try {
      const report = JSON.parse(await runCli(['doctor', '--json'], { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db') }));
      expect(report.checks.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['node', 'disk', 'database']));
      expect(report.checks.find((c: { name: string }) => c.name === 'database').status).toBe(process.env.DATABASE_URL ? 'ok' : 'warn'); // the database suites have a server
      expect(report.ok).toBe(true);
      expect(process.exitCode).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
