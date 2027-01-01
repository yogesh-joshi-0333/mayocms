/**
 * @module services/plugins/package-check.ts
 * @description `mayo plugin:check <dir>` / `mayo theme:check <dir>` (#137 slice):
 * validate a package folder before packing, with no site or database. The same
 * manifest schemas, permission catalogue and security scanner the installer
 * uses, so a green check means the upload will not be refused for these reasons.
 * It does not run plugin code or build a theme.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { PluginManifestSchema } from './plugin-loader.js';
import { pluginModelInputs } from './plugin-models.js';
import { validateManifestPermissions } from './plugin-permissions.js';
import { scanPackageSecurity } from '../shared/security-scanner.js';
import { incompatibility } from '../shared/mayo-range.js';
import { ThemeManifestSchema, themeCompatibilityWarnings } from '../themes/theme-service.js';

export interface PackageCheckReport {
  ok: boolean;
  kind: 'plugin' | 'theme';
  slug: string | null;
  name: string | null;
  version: string | null;
  permissions: string[];
  scannedFiles: number;
  errors: string[];
  warnings: string[];
}

const insideDir = (dir: string, rel: string): string | null => {
  const full = resolve(dir, rel);
  return full === dir || full.startsWith(dir + sep) ? full : null;
};

function readManifest(dir: string, file: string, report: PackageCheckReport): Record<string, unknown> | null {
  const path = join(dir, file);
  if (!existsSync(path)) {
    report.errors.push(`${file} not found in ${dir}`);
    return null;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a JSON object');
    return raw as Record<string, unknown>;
  } catch (err) {
    report.errors.push(`${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function unknownKeys(raw: Record<string, unknown>, known: string[], file: string, report: PackageCheckReport): void {
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) report.warnings.push(`${file}: unknown field "${key}" (ignored on install; a typo?)`);
  }
}

function scan(dir: string, kind: 'plugin' | 'theme', report: PackageCheckReport, blockedIsWarning = false): void {
  // Scan exactly what `plugin:pack`/`theme:pack` ship: dot entries and
  // node_modules are left out of the ZIP, so they are left out of the check.
  const security = scanPackageSecurity(dir, kind, { excludeDotEntries: true });
  report.scannedFiles = security.scannedFiles;
  for (const f of security.findings) {
    const line = `${f.file}: [${f.rule}] ${f.message}`;
    if (f.severity === 'critical' && !blockedIsWarning) report.errors.push(`Security scan blocked: ${line}`);
    else report.warnings.push(`Security scan: ${line}`);
  }
}

const NOT_IN_SANDBOX = ['Buffer', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'Blob', 'FormData', 'Headers', 'process', 'performance', 'setTimeout', 'setInterval', 'setImmediate', 'structuredClone', 'queueMicrotask', 'fetch', 'atob', 'btoa'];

/** Node globals this code calls that plugin code does not have. A text search: a hint, not a proof. */
export function missingGlobals(code: string): string[] {
  const lines = code.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).map((line) => line.replace(/\s\/\/.*$/, ''));
  return NOT_IN_SANDBOX.filter((name) => {
    if (new RegExp(`\\b${name}\\b[^}\\n]*\\} *= *require\\(|\\b(const|let|var|function|class) +${name}\\b`).test(code)) return false;
    return lines.some((line) => new RegExp(`(?<![\\w.$'"\`-])${name}(\\.\\w+)?\\(`).test(line));
  });
}

export function checkPluginPackage(dirArg: string): PackageCheckReport {
  const dir = resolve(dirArg);
  const report: PackageCheckReport = { ok: false, kind: 'plugin', slug: null, name: null, version: null, permissions: [], scannedFiles: 0, errors: [], warnings: [] };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    report.errors.push(`Plugin folder not found: ${dir}`);
    return report;
  }
  const raw = readManifest(dir, 'plugin.json', report);
  if (!raw) return report;
  unknownKeys(raw, Object.keys(PluginManifestSchema.shape), 'plugin.json', report);
  const parsed = PluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) report.errors.push(`plugin.json ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    return report;
  }
  const m = parsed.data;
  report.slug = m.slug;
  report.name = m.name;
  report.version = m.version;
  report.permissions = m.permissions ?? [];

  const unfit = incompatibility(m.name, m.mayo);
  if (unfit) report.errors.push(unfit);

  const permCheck = validateManifestPermissions(report.permissions);
  for (const p of permCheck.invalid) report.errors.push(`Unknown or disallowed permission in plugin.json: ${p}`);
  const has = (p: string) => report.permissions.includes(p);

  if (!m.entry.endsWith('.cjs') && !m.entry.endsWith('.js')) {
    report.errors.push(`Entry "${m.entry}" must be a .cjs or .js file (raw .ts/.mjs host imports are disabled for security).`);
  }
  const entryPath = insideDir(dir, m.entry);
  if (!entryPath) report.errors.push(`Entry "${m.entry}" must stay inside the plugin folder.`);
  else if (!existsSync(entryPath)) report.errors.push(`Entry file not found: ${m.entry}`);
  else {
    for (const name of missingGlobals(readFileSync(entryPath, 'utf8'))) {
      const how = name.startsWith('URL') ? ` Use: const { ${name} } = require('node:url').` : '';
      report.warnings.push(`${m.entry} uses ${name}, which does not exist in the plugin sandbox: this code fails on a site.${how}`);
    }
  }

  if (m.models?.length) {
    if (!has('models:own')) report.errors.push('Plugins with "models" must request the "models:own" permission.');
    try {
      pluginModelInputs(m.slug, m.models);
    } catch (err) {
      report.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  if ((m.content?.postTypes.length ?? 0) + (m.content?.taxonomies.length ?? 0) > 0 && !has('content:types')) {
    report.errors.push('Plugins with "content" must request the "content:types" permission.');
  }
  if (m.secrets?.length && !has('secrets:read') && !report.permissions.some((p) => p.startsWith('http:fetch:'))) {
    report.warnings.push('"secrets" are declared but the plugin can neither read them ("secrets:read") nor use {{secret:name}} in ctx.http.fetch ("http:fetch:<host>").');
  }
  if (m.settings?.length && !has('admin:page')) {
    report.warnings.push('"settings" need the "admin:page" permission, or no settings page is shown.');
  }
  if (m.api?.routes.length && !has('rest:register')) {
    report.errors.push('Plugins with "api.routes" must request the "rest:register" permission, or the declared routes never mount.');
  }
  if (has('rest:register') && !m.api?.routes.length) {
    report.warnings.push('"rest:register" routes are not declared in "api.routes", so they stay out of the published API description.');
  }
  if (m.blocks?.length && !has('shortcodes')) {
    report.warnings.push('"blocks" insert this plugin\'s shortcodes; without the "shortcodes" permission they never render.');
  }
  if (m.jobs?.length && !has('schedules')) {
    report.errors.push('Plugins with "jobs" must request the "schedules" permission, or the declared jobs can never queue or run.');
  }
  // A menu child opens one of this plugin's own model/taxonomy screens; an
  // undeclared name links to a screen that does not exist (warning: the rest
  // of the package still installs).
  const ownModels = new Set(
    ((m.models ?? []) as Array<Record<string, unknown>>).map((model) => model.slug).filter((slug): slug is string => typeof slug === 'string')
  );
  const ownTaxonomies = new Set((m.content?.taxonomies ?? []).map((taxonomy) => taxonomy.slug));
  for (const item of m.admin?.menu ?? []) {
    for (const child of item.children) {
      if (child.model && !ownModels.has(child.model)) {
        report.warnings.push(`Admin menu "${item.id}" child "${child.id}" opens model "${child.model}", which this plugin does not declare in "models".`);
      }
      if (child.taxonomy && !ownTaxonomies.has(child.taxonomy)) {
        report.warnings.push(`Admin menu "${item.id}" child "${child.id}" opens taxonomy "${child.taxonomy}", which this plugin does not declare in "content.taxonomies".`);
      }
    }
  }
  for (const style of m.assets?.styles ?? []) {
    const full = insideDir(dir, style);
    if (!full || !existsSync(full)) report.errors.push(`Declared stylesheet not found: ${style}`);
  }
  const ownCaps = new Set((m.capabilities ?? []).map((c) => `${m.slug}:${c.name}`));
  for (const role of m.roles ?? []) {
    for (const c of role.capabilities ?? []) {
      if (c.startsWith(`${m.slug}:`) && !ownCaps.has(c)) report.errors.push(`Role "${role.name}" uses undeclared capability "${c}".`);
    }
  }
  scan(dir, 'plugin', report);
  report.ok = report.errors.length === 0;
  return report;
}

export function checkThemePackage(dirArg: string): PackageCheckReport {
  const dir = resolve(dirArg);
  const report: PackageCheckReport = { ok: false, kind: 'theme', slug: null, name: null, version: null, permissions: [], scannedFiles: 0, errors: [], warnings: [] };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    report.errors.push(`Theme folder not found: ${dir}`);
    return report;
  }
  const raw = readManifest(dir, 'theme.json', report);
  if (!raw) return report;
  unknownKeys(raw, Object.keys(ThemeManifestSchema.shape), 'theme.json', report);
  const parsed = ThemeManifestSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) report.errors.push(`theme.json ${issue.path.join('.') || '(root)'}: ${issue.message}`);
    return report;
  }
  const m = parsed.data;
  report.slug = m.slug;
  report.name = m.name;
  report.version = m.version;
  const unfit = incompatibility(m.name, m.mayo);
  if (unfit) report.errors.push(unfit);
  if (m.type === 'template' && !existsSync(join(dir, 'index.html'))) {
    report.errors.push('Template themes need index.html in the theme folder.');
  }
  if (m.type === 'astro-ssr') {
    const entryPath = insideDir(dir, m.entry);
    if (!entryPath) report.errors.push(`Entry "${m.entry}" must stay inside the theme folder.`);
    else if (!existsSync(entryPath)) report.errors.push(`Entry file not found: ${m.entry} (build the theme first: mayo theme:build)`);
  }
  for (const shot of m.screenshots ?? []) {
    const full = insideDir(dir, shot);
    if (!full || !existsSync(full)) report.warnings.push(`Declared screenshot not found: ${shot}`);
  }
  report.warnings.push(...themeCompatibilityWarnings(dir, m.type));
  // A compiled astro-ssr theme always scans "blocked" (Astro's runtime reads files);
  // upload needs a trusted signature or a super-admin confirmation (extension-api §2.5),
  // so here it is a warning, not a failed check.
  if (m.type === 'astro-ssr') report.warnings.push('Compiled theme: upload needs a trusted marketplace signature or super-admin confirmation of the scan findings.');
  scan(dir, 'theme', report, m.type === 'astro-ssr');
  report.ok = report.errors.length === 0;
  return report;
}

/** One-line-per-finding text form; the CLI throws it when the check fails. */
export function formatPackageCheck(report: PackageCheckReport): string {
  const lines = [
    report.ok
      ? `${report.kind} '${report.slug}' ${report.version} OK (${report.scannedFiles} file${report.scannedFiles === 1 ? '' : 's'} scanned${report.permissions.length ? `, permissions: ${report.permissions.join(', ')}` : ''})`
      : `${report.kind} check failed${report.slug ? ` for '${report.slug}'` : ''}:`,
    ...report.errors.map((e) => `  error: ${e}`),
    ...report.warnings.map((w) => `  warning: ${w}`),
  ];
  return lines.join('\n');
}
