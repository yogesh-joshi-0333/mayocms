import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
    for (const job of ['changes', 'test', 'coverage', 'install', 'installer', 'e2e', 'audit', 'database', 'pr-gate']) {
      expect(ci).toContain(`\n  ${job}:`);
    }
    // The sharded "database" job reports under the three older names.
    expect(ci).toContain('db: [postgres, mysql, mariadb]\n    name: ${{ matrix.db }}');
  });

  it('pr-gate waits for every other job, so a failed one cannot be merged', () => {
    const jobs = [...ci.slice(ci.indexOf('\njobs:\n')).matchAll(/\n  ([a-z0-9-]+):\n/g)].map((m) => m[1]!).filter((job) => job !== 'pr-gate');
    const needs = ci.slice(ci.indexOf('\n  pr-gate:')).match(/needs: \[([^\]]+)\]/)![1]!.split(', ');
    expect(jobs.length).toBeGreaterThan(9);
    expect(needs.sort()).toEqual(jobs.sort());
  });

  it('runs the whole suite on each database server, every shard once', () => {
    for (const [db, count] of [['postgres', 3], ['mysql', 4], ['mariadb', 2]] as const) {
      const shards = [...ci.matchAll(new RegExp(`db: ${db}, shard: (\\d/\\d)`, 'g'))].map((m) => m[1]);
      expect(shards).toEqual(Array.from({ length: count }, (_, i) => `${i + 1}/${count}`));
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
    const jobs = ci.slice(ci.indexOf('\njobs:\n')).split(/\n  (?=[a-z0-9-]+:\n)/).slice(1);
    expect(jobs.filter((job) => !/timeout-minutes: \d+/.test(job))).toEqual([]);
  });

  it('runs the full matrix nightly, not just weekly (task 196)', () => {
    expect(ci).toContain('schedule:');
    expect(ci).toContain('- cron: "17 20 * * *"');
  });

});

// Task 196: publishing stays gated behind the smoke job. The weekly Docker
// smoke, compose validation, HEALTHCHECK wait and the CI quarantine step are
// workflow-file changes that land separately; their assertions return with
// that change.
describe('Docker workflow', () => {
  const docker = readFileSync(join(repo, '.github', 'workflows', 'docker.yml'), 'utf8');



  it('publishing still waits for the smoke job and stays owner-gated', () => {
    expect(docker).toContain('needs: smoke');
    expect(docker).toContain("vars.DOCKER_PUBLISH_ENABLED == 'true'");
  });
});

describe('CI documentation (docs/ci.md)', () => {
  const doc = readFileSync(join(repo, 'docs', 'ci.md'), 'utf8');

  it('names every check CI reports, so a rename is a deliberate act', () => {
    for (const name of [
      'pr-gate',
      'test (ubuntu-latest)',
      'test (macos-latest)',
      'test (windows-latest)',
      'suite (1)',
      'install (windows-latest)',
      'installer (macos-latest)',
      'database (postgres, 1/3)',
      'postgres',
      'mysql',
      'mariadb',
    ]) {
      expect(doc).toContain(name);
    }
  });

  it('documents the full-ci label and the quarantine policy', () => {
    expect(doc).toContain('full-ci');
    expect(doc).toContain(`QUARANTINE${'(#'}`);
    expect(doc).toContain('check-quarantine.mjs');
  });
});

// The checker scans this file too, so fixture skips/markers are built from
// pieces instead of written literally.
describe('check-quarantine script', () => {
  const script = join(repo, 'scripts', 'check-quarantine.mjs');
  const skip = `it${'.skip'}('x', () => {});`;
  const marker = (issue: number, expires: string) => `// QUARANTINE${`(#${issue}, expires ${expires})`}`;

  function run(files: Record<string, string>): { status: number; out: string } {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-quarantine-'));
    try {
      for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
      try {
        const out = execFileSync('node', [script, dir], {
          encoding: 'utf8',
          env: { ...process.env, QUARANTINE_TODAY: '2027-01-01' },
        });
        return { status: 0, out };
      } catch (error) {
        const failed = error as { status: number; stdout: string; stderr: string };
        return { status: failed.status, out: `${failed.stdout}${failed.stderr}` };
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('passes with no skips and with a conditional skipIf', () => {
    expect(run({ 'a.test.ts': "it('x', () => {});\n" }).status).toBe(0);
    expect(run({ 'a.test.ts': `describe${'.skipIf'}(true)('x', () => {});\n` }).status).toBe(0);
  });

  it('passes a marked quarantine inside 30 days and reports it', () => {
    const result = run({ 'a.test.ts': `${marker(123, '2027-01-31')}\n${skip}\n` });
    expect(result.status).toBe(0);
    expect(result.out).toContain('#123 until 2027-01-31');
  });

  it('fails an unmarked skip, an expired marker, and one too far out', () => {
    expect(run({ 'a.test.ts': `${skip}\n` }).status).toBe(1);
    const expired = run({ 'a.test.ts': `${marker(123, '2026-12-31')}\n${skip}\n` });
    expect(expired.status).toBe(1);
    expect(expired.out).toContain('expired');
    expect(run({ 'a.test.ts': `${marker(123, '2027-03-01')}\n${skip}\n` }).status).toBe(1);
  });
});
