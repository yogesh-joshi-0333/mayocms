#!/usr/bin/env node
/**
 * Cut a release: node scripts/release.mjs <version>   (e.g. 0.2.0)
 *
 * 1. Checks <version> is valid semver and newer than the current one.
 * 2. Requires a clean working tree on `main`.
 * 3. Sets the same version in packages/core (mayocms) and packages/create-mayo
 *    (create-mayo makes new sites depend on mayocms at its own version), refreshes the lockfile.
 * 4. Turns "## [Unreleased]" in CHANGELOG.md into "## [<version>] - <today>" and adds a new
 *    empty "## [Unreleased]" section.
 * 5. Commits "release: v<version>" and creates the annotated tag v<version>.
 * It never pushes or publishes; do that yourself after checking the result.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function compareVersions(a, b) {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) throw new Error(`Not a semver version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return Math.sign(d);
  }
  // A pre-release sorts before the release (1.0.0-rc.1 < 1.0.0).
  if (pa[4] && !pb[4]) return -1;
  if (!pa[4] && pb[4]) return 1;
  return (pa[4] ?? '').localeCompare(pb[4] ?? '');
}

export function assertNewerVersion(current, next) {
  if (!SEMVER.test(next)) throw new Error(`"${next}" is not a valid version (expected e.g. 0.2.0).`);
  if (compareVersions(next, current) <= 0) {
    throw new Error(`New version ${next} must be greater than the current version ${current}.`);
  }
}

export function nextChangelog(text, version, date) {
  const heading = /^## \[Unreleased\][^\n]*$/m;
  if (!heading.test(text)) throw new Error('CHANGELOG.md has no "## [Unreleased]" section.');
  if (new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(text)) {
    throw new Error(`CHANGELOG.md already has a section for ${version}.`);
  }
  const start = text.search(heading);
  const rest = text.slice(start).replace(heading, '');
  const next = rest.search(/^## \[/m);
  const body = next === -1 ? rest : rest.slice(0, next);
  if (!/^\s*[-*] \S/m.test(body)) throw new Error('CHANGELOG.md "## [Unreleased]" has no entries; nothing to release.');
  return text.replace(heading, `## [Unreleased]\n\n## [${version}] - ${date}`);
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function setVersion(file, version) {
  const path = join(ROOT, file);
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.version = version;
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}

function main() {
  const version = process.argv[2];
  if (!version) {
    console.error('Usage: node scripts/release.mjs <version>   (e.g. 0.2.0)');
    process.exit(2);
  }
  const current = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).version;
  assertNewerVersion(current, version);
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') throw new Error('Release from the main branch.');
  if (git('status', '--porcelain')) throw new Error('Working tree is not clean; commit or stash first.');

  const date = new Date().toISOString().slice(0, 10);
  const changelogPath = join(ROOT, 'CHANGELOG.md');
  writeFileSync(changelogPath, nextChangelog(readFileSync(changelogPath, 'utf8'), version, date));
  setVersion('packages/core/package.json', version);
  setVersion('packages/create-mayo/package.json', version);
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  git('add', 'CHANGELOG.md', 'package-lock.json', 'packages/core/package.json', 'packages/create-mayo/package.json');
  git('commit', '-m', `release: v${version}`);
  git('tag', '-a', `v${version}`, '-m', `Mayo v${version}`);
  console.log(`Created commit and tag v${version}. Check it, then: git push origin main --follow-tags`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (err) {
    console.error(`Release failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
