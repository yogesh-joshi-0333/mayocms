import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLI_COMMANDS, runCli } from '../../src/server/cli.js';
import { buildOpenApi } from '../../src/server/http/openapi.js';

// Task 191: the cookbook's 30 answers are checked against the code, not just
// read once. Every command it names must exist with the flags it shows, every
// environment variable must be one the server reads, every API address must
// be a real route, and every docs link must land on a page. The answers that
// are safe to run in a throwaway folder are run for real below.
const core = resolve(import.meta.dirname, '../..');
const repo = join(core, '..', '..');
const docsDir = join(repo, 'docs', 'site', 'src', 'content', 'docs');
const cookbook = readFileSync(join(docsDir, 'guides', 'cookbook.mdx'), 'utf8');

function sourceText(): string {
  const src = join(core, 'src');
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => readFileSync(join(src, f), 'utf8'))
    .join('\n');
}

describe('cookbook (task 191)', () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('has 30 numbered answers, in order', () => {
    const numbers = [...cookbook.matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });

  it('every `npx mayo` command exists and takes the flags shown', () => {
    const problems: string[] = [];
    for (const line of cookbook.split('\n')) {
      const m = /npx mayo ([a-z][a-z0-9:-]*)([^`]*)/.exec(line);
      if (!m) continue;
      const [, command, rest] = m as unknown as [string, string, string];
      const spec = CLI_COMMANDS[command];
      if (!spec) {
        problems.push(`unknown command: ${command}`);
        continue;
      }
      const allowed = new Set([...Object.keys(spec.flags ?? {}), 'help']);
      for (const flag of rest.matchAll(/--([a-z][a-z0-9-]*)/g)) {
        if (!allowed.has(flag[1]!)) problems.push(`${command} does not take --${flag[1]}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every namespaced command named in prose exists', () => {
    const named = new Set([...cookbook.matchAll(/`([a-z]+:[a-z0-9-]+)(?:\s[^`]*)?`/g)].map((m) => m[1]!));
    expect(named.size).toBeGreaterThan(3);
    expect([...named].filter((c) => !(c in CLI_COMMANDS))).toEqual([]);
  });

  it('every environment variable named is one the server reads', () => {
    const named = new Set<string>();
    for (const m of cookbook.matchAll(/`([A-Z][A-Z0-9_]{2,})(?:=[^`]*)?`/g)) named.add(m[1]!);
    for (const m of cookbook.matchAll(/\b([A-Z][A-Z0-9_]{2,})=/g)) named.add(m[1]!);
    expect(named.size).toBeGreaterThan(20);
    const src = sourceText();
    const unread = [...named].filter(
      (v) => !new RegExp(`(?:process\\.env|env)\\??\\.${v}\\b`).test(src) && !new RegExp(`^ {2}${v}:`, 'm').test(src),
    );
    expect(unread).toEqual([]);
  });

  it('every API address named is a real route', () => {
    const paths = new Set(Object.keys(buildOpenApi().paths));
    const app = readFileSync(join(core, 'src', 'server', 'app.ts'), 'utf8');
    const problems: string[] = [];
    for (const m of cookbook.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/[^`\s]+)`/g)) {
      const path = m[2]!.replace(/<[^>]+>/g, '{id}');
      const inSpec = [...paths].some(
        (p) => p.replace(/\{[^}]+\}/g, '{id}') === path,
      );
      if (!inSpec && !app.includes(`'${path}'`)) problems.push(`${m[1]} ${m[2]}`);
    }
    expect(problems).toEqual([]);
  });

  it('every /docs/ link lands on a page', () => {
    const missing: string[] = [];
    for (const m of cookbook.matchAll(/\]\(\/docs\/([^)#]+?)\/?(?:#[^)]*)?\)/g)) {
      const slug = m[1]!;
      if (!existsSync(join(docsDir, `${slug}.mdx`)) && !existsSync(join(docsDir, slug, 'index.mdx'))) {
        missing.push(slug);
      }
    }
    expect(missing).toEqual([]);
  });

  it('runs the safe answers for real in a throwaway site folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cookbook-'));
    const opts = { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db') };
    try {
      // Answer 4: doctor, machine-readable.
      const doctor = JSON.parse(await runCli(['doctor', '--json'], opts));
      expect(doctor.checks.map((c: { name: string }) => c.name)).toContain('node');
      // Answer 15: listing backups of a site with none.
      expect(JSON.parse(await runCli(['backup:list', '--json'], opts))).toEqual({ backups: [] });
      // Answer 28: a migration file is created where the answer says.
      const migration = await runCli(['make:migration', 'create_orders'], opts);
      expect(migration).toContain('create_orders');
      expect(readdirSync(join(dir, 'migrations')).some((f) => f.endsWith('_create_orders.sql'))).toBe(true);
      // Answer 29: theme and plugin starters are created.
      await runCli(['scaffold:theme', 'my-theme'], opts);
      await runCli(['scaffold:plugin', 'my-plugin'], opts);
      expect(existsSync(join(dir, 'themes', 'my-theme', 'theme.json'))).toBe(true);
      expect(existsSync(join(dir, 'plugins', 'my-plugin', 'plugin.json'))).toBe(true);
      // Closing note: diagnostics bundle, machine-readable.
      const diagnostics = JSON.parse(await runCli(['diagnostics', '--json'], opts));
      expect(diagnostics.version).toBeTruthy();
      expect(Array.isArray(diagnostics.checks)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
