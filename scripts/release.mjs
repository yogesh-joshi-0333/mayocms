#!/usr/bin/env node
/**
 * Cut a release: node scripts/release.mjs <version>   (e.g. 0.2.0)
 *
 * 1. Checks <version> is strict semver and newer than the current one.
 * 2. Requires a clean working tree on `main`, no existing v<version> tag, and
 *    both packages at the same current version — all before writing anything.
 *    If a later step fails before the commit, the edited files are restored.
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
// Strict semver: no leading zeros, no empty pre-release identifiers.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;

function comparePrerelease(a, b) {
  const as = a.split('.');
  const bs = b.split('.');
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    // A shorter identifier list sorts first when it is a prefix (alpha < alpha.1).
    if (as[i] === undefined) return -1;
    if (bs[i] === undefined) return 1;
    const aNum = /^\d+$/.test(as[i]);
    const bNum = /^\d+$/.test(bs[i]);
    if (aNum && bNum) {
      const d = BigInt(as[i]) - BigInt(bs[i]);
      if (d !== 0n) return d < 0n ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1; // numeric identifiers sort before alphanumeric ones
    } else if (as[i] !== bs[i]) {
      return as[i] < bs[i] ? -1 : 1;
    }
  }
  return 0;
}

export function compareVersions(a, b) {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) throw new Error(`Not a semver version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) {
    const d = BigInt(pa[i]) - BigInt(pb[i]);
    if (d !== 0n) return d < 0n ? -1 : 1;
  }
  // A pre-release sorts before the release (1.0.0-rc.1 < 1.0.0).
  if (pa[4] && !pb[4]) return -1;
  if (!pa[4] && pb[4]) return 1;
  if (!pa[4] && !pb[4]) return 0;
  return comparePrerelease(pa[4], pb[4]);
}

/** Every reason to refuse, checked before any file is written. */
export function releasePreflight({ branch, dirty, existingTag, coreVersion, createMayoVersion, version }) {
  if (branch !== 'main') throw new Error('Release from the main branch.');
  if (dirty) throw new Error('Working tree is not clean; commit or stash first.');
  if (existingTag) throw new Error(`Tag v${version} already exists; tags are never reused.`);
  if (coreVersion !== createMayoVersion) {
    throw new Error(
      `Package versions do not match (mayocms ${coreVersion}, create-mayo ${createMayoVersion}); fix that first.`,
    );
  }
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

/**
 * Puts the release files back exactly as HEAD has them, index included.
 * Plain `git checkout -- <files>` restores from the index, which after
 * `git add` already holds the new content, so it would restore nothing.
 */
export function restoreReleaseFiles(files, cwd = ROOT) {
  execFileSync('git', ['checkout', 'HEAD', '--', ...files], { cwd, encoding: 'utf8' });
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
  if (process.argv.length > 3) throw new Error(`Unexpected extra argument "${process.argv[3]}".`);
  const current = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).version;
  const createMayoVersion = JSON.parse(readFileSync(join(ROOT, 'packages/create-mayo/package.json'), 'utf8')).version;
  assertNewerVersion(current, version);
  releasePreflight({
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    existingTag: git('tag', '--list', `v${version}`),
    coreVersion: current,
    createMayoVersion,
    version,
  });

  const files = ['CHANGELOG.md', 'package-lock.json', 'packages/core/package.json', 'packages/create-mayo/package.json'];
  const date = new Date().toISOString().slice(0, 10);
  const changelogPath = join(ROOT, 'CHANGELOG.md');
  // Compute the new changelog before writing anything, so a refusal writes nothing.
  const changelog = nextChangelog(readFileSync(changelogPath, 'utf8'), version, date);
  let committed = false;
  try {
    writeFileSync(changelogPath, changelog);
    setVersion('packages/core/package.json', version);
    setVersion('packages/create-mayo/package.json', version);
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--package-lock-only', '--no-audit', '--no-fund'], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    git('add', ...files);
    git('commit', '-m', `release: v${version}`);
    committed = true;
    git('tag', '-a', `v${version}`, '-m', `Mayo v${version}`);
  } catch (err) {
    if (!committed) {
      // No half-cut release: put the edited files back exactly as they were.
      try {
        restoreReleaseFiles(files);
      } catch {
        console.error(`Could not restore ${files.join(', ')}; check git status before retrying.`);
      }
    }
    throw err;
  }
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
