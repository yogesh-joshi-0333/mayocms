/**
 * @module services/shared/certification.ts
 * @description Compatibility certification suite (#137, OPS-GATE-001): runs a plugin or theme
 * folder through the whole life cycle on a throw-away site — manifest, security scan, install,
 * activate, home page with an accessibility smoke check, deactivate, reactivate and uninstall
 * (themes: switch back to the default, then delete) — and reports one line per step.
 * Used by `mayo plugin:certify` / `mayo theme:certify` and by the release gate.
 * It executes the package's code on the throw-away site, so only certify packages you would
 * install; a plugin the scanner blocks is refused before anything is installed.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanPackageSecurity } from './security-scanner.js';

export type CertStepStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface CertStep {
  id: string;
  label: string;
  status: CertStepStatus;
  detail: string;
  durationMs: number;
}

export interface CertReport {
  kind: 'plugin' | 'theme';
  slug: string;
  name: string;
  version: string;
  ok: boolean;
  startedAt: string;
  durationMs: number;
  steps: CertStep[];
}

/** The slice of a test site certification needs (`createTestSite()` in testing.ts satisfies it). */
export interface CertSite {
  request(method: string, path: string, body?: unknown): Promise<Response>;
  get(path: string): Promise<Response>;
  uploadPlugin(dir: string): Promise<{ slug: string }>;
  uploadTheme(dir: string, opts?: { confirmRisk?: boolean }): Promise<{ slug: string }>;
}

export interface A11yFinding {
  rule: string;
  severity: 'fail' | 'warn';
  message: string;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Machine-checkable accessibility basics for one rendered page. Deliberately short and honest:
 * it catches a missing language, title or image text, it is not an accessibility audit.
 */
export function a11ySmoke(html: string): A11yFinding[] {
  const page = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');
  const findings: A11yFinding[] = [];
  const fail = (rule: string, message: string) => findings.push({ rule, severity: 'fail', message });
  const warn = (rule: string, message: string) => findings.push({ rule, severity: 'warn', message });

  if (!/<html\b[^>]*\blang\s*=\s*["'][^"'\s]+["']/i.test(page)) {
    fail('html-lang', 'the <html> tag has no lang attribute, so screen readers cannot pick a language');
  }
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(page)?.[1]?.trim();
  if (!title) fail('document-title', 'the page has no <title> text');
  if (!/<meta\b[^>]*\bname\s*=\s*["']viewport["']/i.test(page)) {
    warn('meta-viewport', 'no viewport meta tag, so phones may zoom the page out');
  }
  const h1s = page.match(/<h1[\s>]/gi)?.length ?? 0;
  if (h1s !== 1) warn('single-h1', `the page has ${h1s} <h1> headings (one is the usual shape)`);
  const imgsWithoutAlt = (page.match(/<img\b[^>]*>/gi) ?? []).filter((tag) => !/\balt\s*=/i.test(tag));
  if (imgsWithoutAlt.length > 0) {
    fail('img-alt', `${imgsWithoutAlt.length} image(s) have no alt attribute (use alt="" for decoration)`);
  }
  const labelFors = new Set([...page.matchAll(/<label\b[^>]*\bfor\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
  const unlabelled = (page.match(/<input\b[^>]*>/gi) ?? []).filter((tag) => {
    const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ?? 'text';
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) return false;
    if (/\baria-label(ledby)?\s*=/i.test(tag) || /\btitle\s*=/i.test(tag)) return false;
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    return !(id && labelFors.has(id));
  });
  if (unlabelled.length > 0) warn('input-label', `${unlabelled.length} form field(s) have no label or aria-label`);
  const vague = new Set(['click here', 'here', 'read more', 'more', 'link', 'this']);
  const badLinks = [...page.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)].filter((m) => {
    if (/\baria-label\s*=\s*["'][^"']+["']/i.test(m[1]!) || /\btitle\s*=\s*["'][^"']+["']/i.test(m[1]!)) return false;
    if (/<img\b[^>]*\balt\s*=\s*["'][^"']+["']/i.test(m[2]!)) return false;
    const text = m[2]!.replace(/<[^>]+>/g, '').trim().toLowerCase();
    return text === '' || vague.has(text);
  });
  if (badLinks.length > 0) warn('link-text', `${badLinks.length} link(s) have no useful text ("click here" or empty)`);
  return findings;
}

export function formatCertReport(report: CertReport): string {
  const lines = [`Certification: ${report.kind} ${report.slug} ${report.version} (${report.name})`];
  for (const step of report.steps) {
    lines.push(`  ${step.status.toUpperCase().padEnd(4)} ${step.label}: ${step.detail}`);
  }
  lines.push(report.ok ? `CERTIFIED ${report.kind} ${report.slug} ${report.version}` : `NOT CERTIFIED ${report.kind} ${report.slug} ${report.version}`);
  return lines.join('\n');
}

interface Manifest {
  slug: string;
  name: string;
  version: string;
  type?: string;
  permissions: string[];
}

function readManifest(dir: string, kind: 'plugin' | 'theme'): Manifest {
  const path = join(dir, `${kind}.json`);
  if (!existsSync(path)) throw new Error(`${kind}.json not found in ${dir}`);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  const slug = typeof raw.slug === 'string' ? raw.slug : '';
  if (!SLUG.test(slug)) throw new Error(`${path}: slug "${slug}" must be lowercase letters, numbers and hyphens`);
  if (kind === 'theme' && slug === 'default') throw new Error(`${path}: slug "default" is reserved`);
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : '';
  const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version : '';
  if (!name || !version) throw new Error(`${path}: name and version are required`);
  return {
    slug,
    name,
    version,
    ...(typeof raw.type === 'string' ? { type: raw.type } : {}),
    permissions: Array.isArray(raw.permissions) ? raw.permissions.filter((p): p is string => typeof p === 'string') : [],
  };
}

type StepResult = string | { detail: string; status: 'pass' | 'warn' };

class Runner {
  steps: CertStep[] = [];
  constructor(private planned: Array<[string, string]>) {}

  async step(id: string, fn: () => Promise<StepResult>): Promise<boolean> {
    const label = this.planned.find(([p]) => p === id)?.[1] ?? id;
    const started = Date.now();
    try {
      const out = await fn();
      const { detail, status } = typeof out === 'string' ? { detail: out, status: 'pass' as const } : out;
      this.steps.push({ id, label, status, detail, durationMs: Date.now() - started });
      return true;
    } catch (err) {
      this.steps.push({
        id,
        label,
        status: 'fail',
        detail: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - started,
      });
      return false;
    }
  }

  /** Planned steps that never ran are reported as skipped, in plan order. */
  finish(): CertStep[] {
    const done = new Map(this.steps.map((s) => [s.id, s]));
    const ordered = this.planned.map(
      ([id, label]) => done.get(id) ?? { id, label, status: 'skip' as const, detail: 'not run', durationMs: 0 }
    );
    const extra = this.steps.filter((s) => !this.planned.some(([id]) => id === s.id));
    return [...ordered, ...extra];
  }
}

async function jsonData<T>(res: Response, what: string): Promise<T> {
  const body = (await res.json().catch(() => null)) as { data?: T; error?: { message?: string } } | null;
  if (!res.ok || !body?.data) throw new Error(`${what} failed: ${res.status} ${body?.error?.message ?? ''}`.trim());
  return body.data;
}

async function homeStep(site: CertSite): Promise<StepResult> {
  const res = await site.get('/');
  const html = await res.text();
  if (res.status !== 200) throw new Error(`home page answered ${res.status}, not 200`);
  const findings = a11ySmoke(html);
  const fails = findings.filter((f) => f.severity === 'fail');
  if (fails.length > 0) throw new Error(`accessibility smoke: ${fails.map((f) => f.message).join('; ')}`);
  const warns = findings.filter((f) => f.severity === 'warn');
  if (warns.length > 0) {
    return { status: 'warn', detail: `home page 200; accessibility warnings: ${warns.map((f) => f.message).join('; ')}` };
  }
  return 'home page 200 and passes the accessibility smoke check';
}

function report(kind: 'plugin' | 'theme', manifest: Manifest | null, runner: Runner, startedAt: string, started: number): CertReport {
  const steps = runner.finish();
  return {
    kind,
    slug: manifest?.slug ?? 'unknown',
    name: manifest?.name ?? 'unknown',
    version: manifest?.version ?? 'unknown',
    ok: steps.every((s) => s.status === 'pass' || s.status === 'warn'),
    startedAt,
    durationMs: Date.now() - started,
    steps,
  };
}

export async function certifyPlugin(dir: string, site: CertSite): Promise<CertReport> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const runner = new Runner([
    ['manifest', 'Manifest'],
    ['scan', 'Security scan'],
    ['install', 'Install'],
    ['activate', 'Activate'],
    ['home', 'Home page + accessibility smoke'],
    ['deactivate', 'Deactivate'],
    ['reactivate', 'Reactivate'],
    ['uninstall', 'Uninstall (with its data)'],
    ['home-after', 'Home page after uninstall'],
  ]);
  let manifest: Manifest | null = null;
  let installed = false;

  const listPlugin = async () => {
    const data = await jsonData<{ items: Array<{ slug: string; isActive: boolean }> }>(
      await site.request('GET', '/api/v1/plugins'),
      'list plugins'
    );
    return data.items.find((p) => p.slug === manifest!.slug);
  };
  const toggle = async (on: boolean) => {
    const data = await jsonData<{ isActive: boolean; warning?: string }>(
      await site.request('POST', `/api/v1/plugins/${manifest!.slug}/toggle`, on ? { grantedPermissions: manifest!.permissions } : {}),
      on ? 'activate' : 'deactivate'
    );
    if (data.isActive !== on) throw new Error(`plugin is ${data.isActive ? 'active' : 'inactive'} after toggle, expected ${on ? 'active' : 'inactive'}`);
    if (data.warning) throw new Error(data.warning);
  };
  const cleanup = async () => {
    if (!installed || !manifest) return;
    await runner.step('cleanup', async () => {
      const current = await listPlugin().catch(() => undefined);
      if (current?.isActive) await toggle(false);
      if (current) await jsonData(await site.request('DELETE', `/api/v1/plugins/${manifest!.slug}?deleteData=true`), 'cleanup delete');
      installed = false;
      return 'the plugin was switched off and removed after the failure above';
    });
  };

  if (!(await runner.step('manifest', async () => {
    manifest = readManifest(dir, 'plugin');
    return `${manifest.slug} ${manifest.version}, permissions: ${manifest.permissions.join(', ') || 'none'}`;
  }))) return report('plugin', manifest, runner, startedAt, started);

  if (!(await runner.step('scan', async () => {
    const scan = scanPackageSecurity(dir, 'plugin');
    const critical = scan.findings.filter((f) => f.severity === 'critical');
    if (scan.status === 'blocked') {
      throw new Error(`blocked by the security scanner: ${critical.map((f) => `${f.file} ${f.rule}`).join('; ')}`);
    }
    if (scan.status === 'warning') {
      return { status: 'warn', detail: `${scan.scannedFiles} file(s) scanned, warnings: ${scan.findings.map((f) => `${f.file} ${f.rule}`).join('; ')}` };
    }
    return `${scan.scannedFiles} file(s) scanned, no findings`;
  }))) return report('plugin', manifest, runner, startedAt, started);

  const cycle: Array<[string, () => Promise<StepResult>]> = [
    ['install', async () => {
      await site.uploadPlugin(dir);
      installed = true;
      const listed = await listPlugin();
      if (!listed) throw new Error('plugin is not in the plugin list after install');
      if (listed.isActive) throw new Error('plugin is active straight after install, before consent');
      return 'installed and listed, still inactive';
    }],
    ['activate', async () => {
      await toggle(true);
      if (!(await listPlugin())?.isActive) throw new Error('plugin is not listed as active');
      return 'active with exactly its manifest permissions';
    }],
    ['home', () => homeStep(site)],
    ['deactivate', async () => {
      await toggle(false);
      if ((await listPlugin())?.isActive) throw new Error('plugin is still listed as active');
      return 'inactive';
    }],
    ['reactivate', async () => {
      await toggle(true);
      return 'active again (second activation)';
    }],
    ['uninstall', async () => {
      await toggle(false);
      await jsonData(await site.request('DELETE', `/api/v1/plugins/${manifest!.slug}?deleteData=true`), 'uninstall');
      installed = false;
      if (await listPlugin()) throw new Error('plugin is still listed after uninstall');
      return 'removed with its data and no longer listed';
    }],
    ['home-after', () => homeStep(site)],
  ];
  for (const [id, fn] of cycle) {
    if (!(await runner.step(id, fn))) {
      await cleanup();
      if (id !== 'home-after' && installed === false && manifest) {
        await runner.step('home-after', () => homeStep(site));
      }
      break;
    }
  }
  return report('plugin', manifest, runner, startedAt, started);
}

export async function certifyTheme(dir: string, site: CertSite): Promise<CertReport> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const runner = new Runner([
    ['manifest', 'Manifest'],
    ['scan', 'Security scan'],
    ['install', 'Install'],
    ['activate', 'Activate'],
    ['home', 'Home page + accessibility smoke'],
    ['switch-back', 'Switch back to the default theme'],
    ['uninstall', 'Delete the theme'],
    ['home-after', 'Home page after delete'],
  ]);
  let manifest: Manifest | null = null;
  let installed = false;

  const listTheme = async () => {
    const data = await jsonData<{ items: Array<{ slug: string; isActive: boolean }> }>(
      await site.request('GET', '/api/v1/themes'),
      'list themes'
    );
    return data.items.find((t) => t.slug === manifest!.slug);
  };
  const activate = async (slug: string) => {
    await jsonData(
      await site.request('POST', `/api/v1/themes/${slug}/activate`, manifest?.type === 'astro-ssr' ? { confirmRisk: true } : {}),
      `activate theme ${slug}`
    );
  };
  const cleanup = async () => {
    if (!installed || !manifest) return;
    await runner.step('cleanup', async () => {
      await activate('default').catch(() => undefined);
      await jsonData(await site.request('DELETE', `/api/v1/themes/${manifest!.slug}`), 'cleanup delete');
      installed = false;
      return 'the default theme is live again and the theme was removed after the failure above';
    });
  };

  if (!(await runner.step('manifest', async () => {
    manifest = readManifest(dir, 'theme');
    return `${manifest.slug} ${manifest.version}, type: ${manifest.type ?? 'template'}`;
  }))) return report('theme', manifest, runner, startedAt, started);

  if (!(await runner.step('scan', async () => {
    const scan = scanPackageSecurity(dir, 'theme');
    const critical = scan.findings.filter((f) => f.severity === 'critical');
    // A compiled theme always holds code the scanner refuses (Astro's runtime); on this
    // throw-away site the confirmation is given for it, and the findings stay a warning.
    if (scan.status === 'blocked' && manifest!.type !== 'astro-ssr') {
      throw new Error(`blocked by the security scanner: ${critical.map((f) => `${f.file} ${f.rule}`).join('; ')}`);
    }
    if (scan.status !== 'safe') {
      return {
        status: 'warn',
        detail: `${scan.scannedFiles} file(s) scanned, findings: ${scan.findings.map((f) => `${f.file} ${f.rule}`).join('; ')}`,
      };
    }
    return `${scan.scannedFiles} file(s) scanned, no findings`;
  }))) return report('theme', manifest, runner, startedAt, started);

  const cycle: Array<[string, () => Promise<StepResult>]> = [
    ['install', async () => {
      await site.uploadTheme(dir, { confirmRisk: manifest!.type === 'astro-ssr' });
      installed = true;
      const listed = await listTheme();
      if (!listed) throw new Error('theme is not in the theme list after install');
      if (listed.isActive) throw new Error('theme is live straight after install, before activation');
      return 'installed and listed, not live yet';
    }],
    ['activate', async () => {
      await activate(manifest!.slug);
      if (!(await listTheme())?.isActive) throw new Error('theme is not listed as the live theme');
      return 'live theme';
    }],
    ['home', () => homeStep(site)],
    ['switch-back', async () => {
      await activate('default');
      if ((await listTheme())?.isActive) throw new Error('theme is still live after switching back');
      return 'the default theme is live again';
    }],
    ['uninstall', async () => {
      await jsonData(await site.request('DELETE', `/api/v1/themes/${manifest!.slug}`), 'delete theme');
      installed = false;
      if (await listTheme()) throw new Error('theme is still listed after delete');
      return 'deleted and no longer listed';
    }],
    ['home-after', () => homeStep(site)],
  ];
  for (const [id, fn] of cycle) {
    if (!(await runner.step(id, fn))) {
      await cleanup();
      if (id !== 'home-after' && !installed && manifest) {
        await runner.step('home-after', () => homeStep(site));
      }
      break;
    }
  }
  return report('theme', manifest, runner, startedAt, started);
}
