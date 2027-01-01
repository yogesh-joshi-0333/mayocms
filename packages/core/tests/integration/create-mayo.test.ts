import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

describe('create-mayo CLI', () => {
  const tempDirs: string[] = [];
  const binPath = resolve(process.cwd(), '..', 'create-mayo', 'bin', 'create-mayo.js');

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  const runInstaller = (cwd: string, args: string[]) =>
    spawnSync(process.execPath, [binPath, ...args], {
      cwd,
      encoding: 'utf8',
    });

  it('scaffolds all expected files with --yes --no-install --no-git and generates random 64-hex-char secrets', () => {
    const parent = mkdtempSync(join(tmpdir(), 'create-mayo-test-'));
    tempDirs.push(parent);

    const res1 = runInstaller(parent, ['site-a', '--yes', '--no-install', '--no-git', '--port', '4555']);
    expect(res1.status).toBe(0);
    expect(res1.stdout).toContain('cd site-a && npm start');
    expect(res1.stdout).toContain('http://localhost:4555/setup');

    const siteA = join(parent, 'site-a');
    for (const rel of [
      'package.json',
      '.env',
      '.gitignore',
      '.npmrc',
      'README.md',
      'mayo.config.ts',
      'data/.gitkeep',
      'uploads/.gitkeep',
      'themes/.gitkeep',
      'plugins/.gitkeep',
    ]) {
      expect(existsSync(join(siteA, rel)), `Missing ${rel}`).toBe(true);
    }

    const pkg = JSON.parse(readFileSync(join(siteA, 'package.json'), 'utf8')) as {
      private: boolean;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      engines: Record<string, string>;
    };
    expect(pkg.engines.node).toBe('^24.11.0 || ^26.13.0');
    expect(readFileSync(join(siteA, '.npmrc'), 'utf8')).toContain('engine-strict=true');
    expect(readFileSync(join(siteA, 'mayo.config.ts'), 'utf8')).toContain("import { defineConfig } from 'mayocms';");
    expect(pkg.allowScripts).toEqual({ 'better-sqlite3': true, argon2: true });
    // A new site must not get an older version of a package than the repository allows itself.
    const repo = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { overrides: unknown };
    expect(pkg.overrides).toEqual(repo.overrides);
    expect(pkg.private).toBe(true);
    expect(pkg.scripts.start).toBe('mayo start');
    expect(pkg.scripts.migrate).toBe('mayo migrate');
    const installerPkg = JSON.parse(
      readFileSync(resolve(process.cwd(), '..', 'create-mayo', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(pkg.dependencies.mayocms).toBe(`^${installerPkg.version}`);

    const envA = readFileSync(join(siteA, '.env'), 'utf8');
    const matchA = envA.match(/^MAYO_SECRET_KEY=([0-9a-f]{64})$/m);
    expect(matchA).not.toBeNull();
    if (process.platform !== 'win32') {
      expect(statSync(join(siteA, '.env')).mode & 0o077).toBe(0);
    }

    const res2 = runInstaller(parent, ['site-b', '--yes', '--no-install', '--no-git']);
    expect(res2.status).toBe(0);
    const envB = readFileSync(join(parent, 'site-b', '.env'), 'utf8');
    const matchB = envB.match(/^MAYO_SECRET_KEY=([0-9a-f]{64})$/m);
    expect(matchB).not.toBeNull();
    expect(matchB![1]).not.toBe(matchA![1]);
  });

  it('refuses a non-empty target directory unless --force is passed', () => {
    const parent = mkdtempSync(join(tmpdir(), 'create-mayo-force-'));
    tempDirs.push(parent);
    const target = join(parent, 'existing');
    runInstaller(parent, ['existing', '--yes', '--no-install', '--no-git']);
    writeFileSync(join(target, 'extra.txt'), 'keep');

    const refused = runInstaller(parent, ['existing', '--yes', '--no-install', '--no-git']);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('not empty');

    const forced = runInstaller(parent, ['existing', '--yes', '--no-install', '--no-git', '--force']);
    expect(forced.status).toBe(0);
  });

  it('--force never overwrites an existing .env or package.json', () => {
    const parent = mkdtempSync(join(tmpdir(), 'create-mayo-keep-'));
    tempDirs.push(parent);
    const target = join(parent, 'site');
    runInstaller(parent, ['site', '--yes', '--no-install', '--no-git']);
    const envBefore = readFileSync(join(target, '.env'), 'utf8');
    const pkgBefore = readFileSync(join(target, 'package.json'), 'utf8');

    const forced = runInstaller(parent, ['site', '--yes', '--no-install', '--no-git', '--force']);
    expect(forced.status).toBe(0);
    expect(readFileSync(join(target, '.env'), 'utf8')).toBe(envBefore);
    expect(readFileSync(join(target, 'package.json'), 'utf8')).toBe(pkgBefore);
    expect(forced.stdout).toContain('Kept existing files');
  });

  it('rejects invalid project names', () => {
    const parent = mkdtempSync(join(tmpdir(), 'create-mayo-name-'));
    tempDirs.push(parent);
    const res = runInstaller(parent, ['bad:name', '--yes', '--no-install', '--no-git']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Invalid project name');
  });

  it('accepts a full path whose parent folder holds a colon (a Windows drive), and refuses an address that is not http(s) or holds a line break', () => {
    const parent = mkdtempSync(join(tmpdir(), 'create-mayo-path-'));
    tempDirs.push(parent);
    // On Windows the temp folder's own path starts with a drive; elsewhere a folder name may hold the colon.
    const full = process.platform === 'win32' ? join(parent, 'site') : join(parent, 'drive:', 'site');
    expect(runInstaller(parent, [full, '--yes', '--no-install', '--no-git']).status).toBe(0);
    expect(existsSync(join(full, '.env'))).toBe(true);
    for (const bad of ['javascript:alert(1)', 'https://example.com\nMAYO_SETUP_TOKEN=x', 'example.com']) {
      const res = runInstaller(parent, ['other', '--yes', '--no-install', '--no-git', '--url', bad]);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('Invalid site URL');
    }
    expect(existsSync(join(parent, 'other'))).toBe(false);
  });
});
