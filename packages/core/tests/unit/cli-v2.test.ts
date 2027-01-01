import { closeDatabase } from '../../src/server/db/client.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CLI_COMMANDS, CliError, runCli } from '../../src/server/cli.js';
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

  it('unknown flag exits 2 and names the flag and command (#185)', async () => {
    const err = await runCli(['db:status', '--bogus']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(2);
    expect((err as Error).message).toContain('--bogus');
    expect((err as Error).message).toContain('db:status');
    await expect(runCli(['make:view', 'x', '-z'])).rejects.toMatchObject({ exitCode: 2 });
  });

  it('missing flag value and boolean flag with a value exit 2', async () => {
    await expect(runCli(['start', '--port'])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['db:seed', '--force=true'])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['marketplace:sign', 'x.zip', '--key'])).rejects.toMatchObject({ exitCode: 2 });
  });

  it('unknown command exits 2 and suggests the closest command', async () => {
    const err = await runCli(['db:statsu']).catch((e: unknown) => e);
    expect(err).toMatchObject({ exitCode: 2 });
    expect((err as Error).message).toContain("Unknown command 'db:statsu'");
    expect((err as Error).message).toContain('db:status');
  });

  it('every registered command has help, and help <command> works', async () => {
    for (const name of Object.keys(CLI_COMMANDS)) {
      expect(await runCli([name, '--help']), name).toContain(name);
    }
    expect(await runCli(['help', 'backup:restore'])).toContain('backup:restore');
    expect(await runCli(['--help'])).toContain('Exit codes');
  });

  it.each([
    ['backup:restore', 'x.db'],
    ['backup:bundle-restore', 'some-folder'],
    ['db:rollback'],
    ['db:switch', '--to', 'sqlite'],
    ['update'],
    ['update:rollback', 'snap1'],
  ])('destructive %s needs --yes in a non-TTY (exit 4)', async (...argv: string[]) => {
    const err = await runCli(argv, { isTTY: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(4);
    expect((err as Error).message).toContain('--yes');
  });

  it('destructive commands ask in a TTY; declining exits 4, accepting proceeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-yes-'));
    try {
      const opts = { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db'), isTTY: true };
      await expect(runCli(['backup:restore', 'x.db'], { ...opts, confirm: async () => false })).rejects.toMatchObject({ exitCode: 4 });
      // Accepted: the gate passes and the restore itself fails (no such backup), not exit 4.
      const err = await runCli(['backup:restore', 'x.db'], { ...opts, confirm: async () => true }).catch((e: unknown) => e);
      expect((err as CliError).exitCode).not.toBe(4);
      // --yes skips the question even in a TTY.
      const err2 = await runCli(['backup:restore', 'x.db', '--yes'], { ...opts, confirm: async () => { throw new Error('must not ask'); } }).catch((e: unknown) => e);
      expect((err2 as Error).message).not.toContain('must not ask');
    } finally {
      closeDatabase(); // Windows cannot delete an open database file
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('db:switch --dry-run is not destructive and needs no --yes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-dry-'));
    try {
      const out = await runCli(['db:switch', '--to', 'sqlite', '--path', 'data/other.db', '--dry-run'], {
        baseDir: dir, dbPath: join(dir, 'data', 'mayo.db'), isTTY: false,
      }).catch((e: Error) => e.message);
      expect(out).not.toContain('--yes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backup:list and update:status speak --json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-json-'));
    try {
      expect(JSON.parse(await runCli(['backup:list', '--json'], { baseDir: dir }))).toEqual({ backups: [] });
      const status = JSON.parse(await runCli(['update:status', '--json'], { baseDir: dir }));
      expect(status.version).toBe(getMayoVersion());
      expect(status.state.status).toBeDefined();
      expect(Array.isArray(status.snapshots)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('commands added after the registry (privacy, config, checks, AI) are registered with their flags', async () => {
    for (const name of [
      'privacy:export', 'privacy:erase', 'config:export', 'config:import', 'config:reset',
      'plugin:check', 'theme:check', 'ai:tools', 'ai:call', 'ai:proposals', 'ai:policy', 'ai:audit',
      'themes:validate', 'theme:validate', 'themes:new', 'themes:pack',
    ]) {
      expect(CLI_COMMANDS[name], name).toBeDefined();
      await expect(runCli([name, '--bogus']), name).rejects.toMatchObject({ exitCode: 2 });
    }
    // Their real flags pass validation (the handlers then fail on their own terms).
    await expect(runCli(['config:reset'])).rejects.toThrow(/--force/);
    await expect(runCli(['privacy:erase', 'not-an-email', '--yes'])).rejects.toThrow(/Usage/);
    expect(await runCli(['ai:tools'])).toContain('create_post');
    // themes:* flags are checked too: --out needs a value, --astro takes none.
    await expect(runCli(['themes:pack', 'some-dir', '--out'])).rejects.toMatchObject({ exitCode: 2 });
    await expect(runCli(['themes:new', 'some-theme', '--astro=true'])).rejects.toMatchObject({ exitCode: 2 });
  });

  it('routes:list lists core and developer routes, text and --json (tasks 147/148)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-routes-'));
    try {
      mkdirSync(join(dir, 'controllers'), { recursive: true });
      writeFileSync(join(dir, 'controllers', 'HelloController.mjs'), 'export default { index: () => "hi" };\n');
      writeFileSync(
        join(dir, 'routes.mjs'),
        'export default [{ method: "GET", path: "/hello", controller: "HelloController.index", name: "hello" }];\n'
      );
      const opts = { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db') };
      const text = await runCli(['routes:list'], opts);
      expect(text).toContain('ALL /api/* (core)');
      expect(text).toContain('GET /hello (developer) hello');
      const report = JSON.parse(await runCli(['routes:list', '--json'], opts));
      expect(report.items).toContainEqual(expect.objectContaining({ source: 'developer', method: 'GET', path: '/hello', name: 'hello' }));
      expect(report.items).toContainEqual(expect.objectContaining({ source: 'core', path: '/healthz' }));
      expect(Array.isArray(report.conflicts)).toBe(true);
      await expect(runCli(['routes:list', '--bogus'], opts)).rejects.toMatchObject({ exitCode: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backup:bundle warns an unlocked bundle is readable, and only mentions a passphrase when locked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-bundle-'));
    const prev = process.env.MAYO_BACKUP_PASSPHRASE;
    try {
      mkdirSync(join(dir, 'uploads'), { recursive: true });
      writeFileSync(join(dir, 'uploads', 'photo.webp'), 'not-a-real-image');
      const opts = { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db') };
      await runCli(['db:migrate'], opts); // a real site's database, so the backup passes its schema check
      delete process.env.MAYO_BACKUP_PASSPHRASE;
      const open = await runCli(['backup:bundle', join(dir, 'open-bundle')], opts);
      expect(open).toContain('not locked');
      expect(open).not.toContain('passphrase');
      process.env.MAYO_BACKUP_PASSPHRASE = 'correct horse battery';
      const locked = await runCli(['backup:bundle', join(dir, 'locked-bundle')], opts);
      expect(locked).toContain('locked');
      expect(locked).toContain('Keep the passphrase safe');
    } finally {
      if (prev === undefined) delete process.env.MAYO_BACKUP_PASSPHRASE;
      else process.env.MAYO_BACKUP_PASSPHRASE = prev;
      closeDatabase(); // Windows cannot delete an open database file
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('db:status --json reports pending migrations and sets exit code 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-cli-status-'));
    try {
      const report = JSON.parse(await runCli(['db:status', '--json'], { baseDir: dir, dbPath: join(dir, 'data', 'mayo.db') }));
      if (!process.env.DATABASE_URL) {
        expect(report.upToDate).toBe(false);
        expect(report.pending.length).toBeGreaterThan(0);
        expect(process.exitCode).toBe(1);
      }
    } finally {
      closeDatabase(); // Windows cannot delete an open database file
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
