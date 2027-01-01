/**
 * @module services/plugins/plugin-certify.ts
 * @description `mayo plugin:certify <dir>` (#137): the marketplace-readiness
 * report on top of `plugin:check`. The package check stays the gate (a plugin
 * it refuses is `not-ready`); certification adds the things a listing needs —
 * description, author, licence, home page, Mayo range, README, CHANGELOG,
 * least-privilege permissions, host-bound secrets, a clean folder — as scored
 * pass/warn/fail checks. It never runs plugin code and needs no site/database.
 *
 * Grades: `certified` (no fail, score >= 90), `ready` (no fail; warnings to
 * fix), `not-ready` (a fail). `--strict` in the CLI refuses anything below
 * certified, so CI can hold a listing to the full bar.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkPluginPackage } from './package-check.js';
import { PluginManifestSchema, type PluginManifest } from './plugin-loader.js';
import { reservedPluginSlugMessage } from './plugin-reserved.js';
import { DEFAULT_PERMISSIONS } from '../installer/seeder.js';

export type CertifyStatus = 'pass' | 'warn' | 'fail';
export interface CertifyCheck {
  id: string;
  group: 'package' | 'manifest' | 'docs' | 'permissions' | 'folder';
  status: CertifyStatus;
  message: string;
}
export interface PluginCertifyReport {
  slug: string | null;
  name: string | null;
  version: string | null;
  /** 0–100: pass = 1, warn = 0.5, fail = 0, averaged over every check. */
  score: number;
  grade: 'certified' | 'ready' | 'not-ready';
  checks: CertifyCheck[];
  /** plugin:check errors/warnings, verbatim, so the report stands alone. */
  errors: string[];
  warnings: string[];
}

/** Permissions a listing should justify in its README; asking is allowed, silently asking is not certified. */
const HIGH_RISK = ['payments:checkout', 'payments:refund', 'payments:gateway', 'secrets:read', 'mail:send', 'users:read', 'users:roles:own', 'members:grant', 'files:private', 'cli:commands'];
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MAX_PACKAGE_BYTES = 10 * 1024 * 1024;

function folderStats(dir: string): { files: number; bytes: number; stray: string[] } {
  let files = 0;
  let bytes = 0;
  const stray: string[] = [];
  const walk = (at: string, rel: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.name === 'node_modules' || entry.name === '.env' || entry.name.startsWith('.env.')) {
        stray.push(childRel);
        continue;
      }
      if (entry.isDirectory()) walk(join(at, entry.name), childRel);
      else if (entry.isFile()) {
        files += 1;
        bytes += statSync(join(at, entry.name)).size;
      }
    }
  };
  walk(dir, '');
  return { files, bytes, stray };
}

const firstExisting = (dir: string, names: string[]): string | null => names.find((n) => existsSync(join(dir, n))) ?? null;

export function certifyPluginPackage(dirArg: string): PluginCertifyReport {
  const dir = resolve(dirArg);
  const base = checkPluginPackage(dir);
  const checks: CertifyCheck[] = [];
  const add = (id: string, group: CertifyCheck['group'], status: CertifyStatus, message: string) => checks.push({ id, group, status, message });

  add(
    'package-check',
    'package',
    base.ok ? 'pass' : 'fail',
    base.ok ? `plugin:check passes (${base.scannedFiles} files scanned).` : `plugin:check refuses this package: ${base.errors.join('; ')}`
  );
  if (base.warnings.length) add('package-warnings', 'package', 'warn', `plugin:check warnings: ${base.warnings.join('; ')}`);

  let manifest: PluginManifest | null = null;
  try {
    const parsed = PluginManifestSchema.safeParse(JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8')));
    if (parsed.success) manifest = parsed.data;
  } catch {
    manifest = null;
  }
  if (!manifest) {
    return finish(base, checks);
  }
  const m = manifest;

  const reserved = reservedPluginSlugMessage(m.slug);
  add('slug', 'manifest', reserved ? 'fail' : 'pass', reserved ?? `Slug "${m.slug}" is not reserved by the core API.`);
  add(
    'description',
    'manifest',
    m.description.trim().length >= 20 ? 'pass' : 'warn',
    m.description.trim().length >= 20 ? 'Description says what the plugin does.' : 'Add a description of at least 20 characters: listings and the consent screen show it.'
  );
  add('author', 'manifest', m.author && m.author !== 'mayo' ? 'pass' : 'warn', m.author && m.author !== 'mayo' ? `Author: ${m.author}.` : 'Set "author" in plugin.json (it defaults to "mayo").');
  add('license', 'manifest', m.license ? 'pass' : 'warn', m.license ? `Licence: ${m.license}.` : 'Declare "license" in plugin.json (e.g. "MIT") so buyers know the terms.');
  add(
    'links',
    'manifest',
    m.homepage || m.repository ? 'pass' : 'warn',
    m.homepage || m.repository ? 'Home page / repository declared.' : 'Declare "homepage" or "repository" so users can find docs and report issues.'
  );
  add('mayo-range', 'manifest', m.mayo ? 'pass' : 'warn', m.mayo ? `Mayo range: ${m.mayo}.` : 'Declare "mayo" (e.g. ">=0.1.0") so incompatible sites refuse the plugin up front.');
  add('version', 'manifest', SEMVER.test(m.version) ? 'pass' : 'warn', SEMVER.test(m.version) ? `Version ${m.version} is semver.` : `Version "${m.version}" is not semver (x.y.z); updates compare versions.`);
  add('manifest-version', 'manifest', m.manifestVersion === 2 ? 'pass' : 'warn', m.manifestVersion === 2 ? 'Manifest version 2.' : 'Set "manifestVersion": 2 for the current plugin platform.');

  const readme = firstExisting(dir, ['README.md', 'readme.md', 'README.txt']);
  const readmeText = readme ? readFileSync(join(dir, readme), 'utf8') : '';
  add(
    'readme',
    'docs',
    readme && readmeText.trim().length >= 200 ? 'pass' : 'warn',
    !readme ? 'Add README.md: what it does, how to install and use it.' : readmeText.trim().length >= 200 ? 'README.md documents the plugin.' : 'README.md is very short; document install, use and permissions.'
  );
  const changelog = firstExisting(dir, ['CHANGELOG.md', 'changelog.md']);
  const changelogText = changelog ? readFileSync(join(dir, changelog), 'utf8') : '';
  add(
    'changelog',
    'docs',
    changelog && changelogText.includes(m.version) ? 'pass' : 'warn',
    !changelog ? 'Add CHANGELOG.md so updaters can see what changed.' : changelogText.includes(m.version) ? 'CHANGELOG.md covers this version.' : `CHANGELOG.md does not mention version ${m.version}.`
  );
  const licenseFile = firstExisting(dir, ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md']);
  add('license-file', 'docs', licenseFile ? 'pass' : 'warn', licenseFile ? `${licenseFile} ships with the package.` : 'Ship a LICENSE file with the full licence text.');

  const risky = (m.permissions ?? []).filter((p) => HIGH_RISK.includes(p) || p.startsWith('http:fetch:'));
  add(
    'permissions',
    'permissions',
    risky.length ? 'warn' : 'pass',
    risky.length
      ? `High-risk permissions (${risky.join(', ')}): justify each in the README; the consent screen lists them.`
      : `${(m.permissions ?? []).length} permission(s), none high-risk.`
  );
  const unbound = (m.secrets ?? []).filter((s) => !s.hosts?.length);
  if ((m.secrets ?? []).length) {
    add(
      'secrets',
      'permissions',
      unbound.length ? 'warn' : 'pass',
      unbound.length
        ? `Secrets without "hosts" (${unbound.map((s) => s.name).join(', ')}): bind each {{secret:name}} to the exact hosts it may be sent to.`
        : 'Every secret is bound to its hosts.'
    );
  }
  // A widget gated on a permission nobody holds (a typo, say) is invisible
  // to everyone but super-admins (task 155): warn, since another plugin
  // could provide that capability on a given site.
  const widgetPermissions = (m.dashboardWidgets ?? []).map((w) => w.permission).filter((perm): perm is string => Boolean(perm));
  if (widgetPermissions.length) {
    const known = new Set<string>([
      ...DEFAULT_PERMISSIONS.map((perm) => perm.id),
      ...(m.capabilities ?? []).map((cap) => `${m.slug}:${cap.name}`),
    ]);
    const unknown = widgetPermissions.filter(
      (perm) => !known.has(perm) && !/^model:[a-z0-9-]+:(read|create|update|delete|publish|all)$/.test(perm)
    );
    add(
      'widget-permissions',
      'permissions',
      unknown.length ? 'warn' : 'pass',
      unknown.length
        ? `Dashboard widget permission(s) ${unknown.join(', ')} are not a core permission or this plugin's own capability: only super-admins see the card unless another plugin provides that permission. Check for a typo.`
        : 'Every dashboard widget permission is a core permission or this plugin\'s own capability.'
    );
  }
  // The same typo trap in declared API routes and admin menus/pages (task
  // 137): a permission nobody holds locks everyone but super-admins out of
  // the route or hides the menu. Warn only, as another plugin may provide it.
  const declaredPermissions = [
    ...(m.api?.routes ?? []).map((route) => route.permission),
    ...(m.admin?.menu ?? []).flatMap((item) => [item.capability, ...item.children.map((child) => child.capability)]),
    ...Object.values(m.admin?.pages ?? {}).map((page) => page.capability),
  ].filter((perm): perm is string => Boolean(perm) && perm !== 'user');
  if (declaredPermissions.length) {
    const known = new Set<string>([
      ...DEFAULT_PERMISSIONS.map((perm) => perm.id),
      ...(m.capabilities ?? []).map((cap) => `${m.slug}:${cap.name}`),
    ]);
    const unknown = [...new Set(declaredPermissions)].filter(
      (perm) => !known.has(perm) && !/^model:[a-z0-9-]+:(read|create|update|delete|publish|all)$/.test(perm)
    );
    add(
      'declared-permissions',
      'permissions',
      unknown.length ? 'warn' : 'pass',
      unknown.length
        ? `Declared permission(s) ${unknown.join(', ')} in api routes or admin menus/pages are not a core permission or this plugin's own capability: only super-admins get in unless another plugin provides that permission. Check for a typo.`
        : 'Every permission declared in api routes and admin menus/pages is a core permission or this plugin\'s own capability.'
    );
  }
  const undocumentedHooks = [...(m.provides?.actions ?? []), ...(m.provides?.filters ?? [])].filter((h) => typeof h === 'string' || !h.description);
  if (undocumentedHooks.length) {
    add('provides', 'permissions', 'warn', 'Provided hooks without a description: add { name, description } so other plugins can use them.');
  }

  if (existsSync(dir) && statSync(dir).isDirectory()) {
    const stats = folderStats(dir);
    add(
      'folder',
      'folder',
      stats.stray.length ? 'warn' : 'pass',
      stats.stray.length ? `Keep ${stats.stray.join(', ')} out of the package folder (packing excludes them, but they invite mistakes).` : 'No node_modules or .env in the package folder.'
    );
    add(
      'size',
      'folder',
      stats.bytes > MAX_PACKAGE_BYTES ? 'warn' : 'pass',
      stats.bytes > MAX_PACKAGE_BYTES
        ? `Package is ${(stats.bytes / 1024 / 1024).toFixed(1)} MB (${stats.files} files); trim assets before listing.`
        : `Package size ${(stats.bytes / 1024).toFixed(0)} KB in ${stats.files} files.`
    );
  }
  return finish(base, checks);
}

function finish(base: ReturnType<typeof checkPluginPackage>, checks: CertifyCheck[]): PluginCertifyReport {
  const points = checks.reduce((sum, c) => sum + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0);
  const score = checks.length ? Math.round((points / checks.length) * 100) : 0;
  const failed = checks.some((c) => c.status === 'fail');
  return {
    slug: base.slug,
    name: base.name,
    version: base.version,
    score,
    grade: failed ? 'not-ready' : score >= 90 ? 'certified' : 'ready',
    checks,
    errors: base.errors,
    warnings: base.warnings,
  };
}

/** Human form for the CLI; --json prints the report object instead. */
export function formatPluginCertify(report: PluginCertifyReport): string {
  const mark = { pass: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
  return [
    `plugin:certify '${report.slug ?? '?'}' ${report.version ?? ''} — ${report.grade} (score ${report.score}/100)`,
    ...report.checks.map((c) => `  [${mark[c.status]}] ${c.group}/${c.id}: ${c.message}`),
  ].join('\n');
}
