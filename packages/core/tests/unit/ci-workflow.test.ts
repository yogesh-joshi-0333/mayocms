import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// main requires these checks by name ("test (macos-latest)" ...). If a job or an operating system is dropped from the
// matrix, the pull request waits for a check that will never report. Skipping work is done with the "allos" switch
// (steps skipped, job passes in seconds), never by removing a name.
const repo = resolve(import.meta.dirname, '../../../..');
const ci = readFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');

describe('CI workflow', () => {
  it.each(['test', 'install', 'installer'])('job %s still lists all three operating systems', (job) => {
    const block = ci.slice(ci.indexOf(`\n  ${job}:`));
    const os = block.match(/os: \[([^\]]+)\]/)![1]!;
    for (const name of ['ubuntu-latest', 'macos-latest', 'windows-latest']) expect(os).toContain(name);
  });

  it('keeps every required job', () => {
    for (const job of ['changes', 'test', 'coverage', 'install', 'installer', 'e2e', 'audit', 'postgres', 'mysql', 'mariadb']) {
      expect(ci).toContain(`\n  ${job}:`);
    }
  });

  it('runs the unit and integration suite in shards on every code pull request (MAYO-01)', () => {
    const block = ci.slice(ci.indexOf('\n  suite:'));
    const head = block.slice(0, block.indexOf('steps:'));
    expect(head).toContain('runs-on: ubuntu-latest');
    expect(head).toContain('shard: [1, 2, 3, 4]');
    expect(block).toContain('npm test -- --shard=${{ matrix.shard }}/4');
    expect(head).toContain("needs.changes.outputs.code != 'false'");
  });

  it('runs the per-system test, install and installer jobs only on a full run (allos)', () => {
    expect(ci).toContain('allos: ${{ steps.scope.outputs.allos }}');
    expect(ci).toMatch(/if \[ "\$EVENT" = "schedule" \] \|\| \[ "\$EVENT" = "workflow_dispatch" \] \|\| \[ "\$FULL_LABEL" = "true" \]; then allos=true/);
    expect(ci.match(/RUN: \$\{\{ needs\.changes\.outputs\.allos != 'false' && 'true' \|\| 'false' \}\}/g)).toHaveLength(3);
  });

  it.each(['test', 'install', 'installer'])('job %s does not wait for a Windows or macOS runner on a normal run', (job) => {
    const block = ci.slice(ci.indexOf(`\n  ${job}:`));
    expect(block.slice(0, block.indexOf('steps:'))).toContain("runs-on: ${{ (matrix.os != 'ubuntu-latest' && needs.changes.outputs.allos == 'false') && 'ubuntu-latest' || matrix.os }}");
  });

  it('every job still stops after a time limit', () => {
    const jobs = ci.slice(ci.indexOf('\njobs:\n')).split(/\n  (?=[a-z]+:\n)/).slice(1);
    expect(jobs.filter((job) => !/timeout-minutes: \d+/.test(job))).toEqual([]);
  });
});
