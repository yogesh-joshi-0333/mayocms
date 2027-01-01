/* eslint-disable @typescript-eslint/no-explicit-any -- fake req/res and the generated OpenAPI doc */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/server/cli.js';
import { certifyPluginPackage } from '../../src/server/services/plugins/plugin-certify.js';
import { generatePluginTypes } from '../../src/server/services/plugins/plugin-types-gen.js';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import { createRateLimiter, resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { buildOpenApi } from '../../src/server/http/openapi.js';

// Round 9 plugin/API6: 137 certification report, 136 generated per-plugin
// types, manifest license/homepage/repository, rate-limit headers + the
// OpenAPI 429 answer on limited routes.
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-r9-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const full = {
  slug: 'cert-one',
  name: 'Cert One',
  version: '1.2.3',
  description: 'A well described plugin that does one clear thing for a site.',
  author: 'Jane Dev',
  license: 'MIT',
  homepage: 'https://example.com/cert-one',
  repository: 'https://example.com/cert-one/repo',
  mayo: '>=0.1.0',
  entry: 'index.cjs',
  permissions: ['shortcodes', 'models:own', 'admin:page'],
  settings: [
    { key: 'greeting', label: 'Greeting', type: 'text', default: 'hi' },
    { key: 'count', label: 'Count', type: 'number' },
    { key: 'mode', label: 'Mode', type: 'select', options: ['a', 'b'] },
  ],
  models: [
    {
      slug: 'thing',
      label: 'Thing',
      fields: [
        { name: 'title', label: 'Title', type: 'text', required: true },
        { name: 'price', label: 'Price', type: 'decimal' },
        { name: 'state', label: 'State', type: 'select', options: ['open', 'done'], required: true },
        { name: 'tags', label: 'Tags', type: 'multiselect', options: ['x', 'y'] },
        { name: 'owner', label: 'Owner', type: 'belongsTo', target: 'thing' },
      ],
    },
  ],
  capabilities: [{ name: 'manage-things', description: 'Manage things' }],
  secrets: [{ name: 'api-key', label: 'API key', hosts: ['api.example.com'] }],
  provides: { actions: ['thing_saved'], services: [{ name: 'things', description: 'Thing service' }] },
};

function pluginDir(name: string, manifest: Record<string, unknown>, extra: Record<string, string> = {}): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'index.cjs'), 'module.exports = { register() {} };');
  for (const [file, body] of Object.entries(extra)) writeFileSync(join(dir, file), body);
  return dir;
}
const docs = {
  'README.md': `# Cert One\n\n${'Install it from Admin, then use the shortcode on any page. '.repeat(6)}`,
  'CHANGELOG.md': '# Changelog\n\n## 1.2.3\n\n- First certified release.\n',
  LICENSE: 'MIT License\n',
};

describe('manifest license/homepage/repository', () => {
  it('accepts them and refuses a non-URL homepage', () => {
    expect(PluginManifestSchema.safeParse(full).success).toBe(true);
    expect(PluginManifestSchema.safeParse({ ...full, homepage: 'not a url' }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ ...full, repository: 'javascript:alert(1)' }).success).toBe(false);
  });
});

describe('plugin:certify (137)', () => {
  it('certifies a complete package and reports score/checks as JSON', async () => {
    const dir = pluginDir('full', full, docs);
    const report = certifyPluginPackage(dir);
    expect(report.grade).toBe('certified');
    expect(report.score).toBeGreaterThanOrEqual(90);
    expect(report.checks.every((c) => c.status !== 'fail')).toBe(true);
    const out = await runCli(['plugin:certify', dir, '--json']);
    expect(JSON.parse(out)).toMatchObject({ slug: 'cert-one', grade: 'certified' });
  });

  it('a bare package is ready-with-warnings, not certified; --strict refuses it', async () => {
    const dir = pluginDir('bare', { slug: 'bare-one', name: 'Bare', version: '1', entry: 'index.cjs', permissions: [] });
    const report = certifyPluginPackage(dir);
    expect(report.grade).toBe('ready');
    expect(report.checks.some((c) => c.id === 'license' && c.status === 'warn')).toBe(true);
    expect(report.checks.some((c) => c.id === 'readme' && c.status === 'warn')).toBe(true);
    await expect(runCli(['plugin:certify', dir, '--strict'])).rejects.toThrow(/certif/i);
  });

  it('warns when a dashboard widget names a permission nobody holds (task 155)', () => {
    const typo = pluginDir('widget-typo', {
      ...full,
      slug: 'widget-typo',
      dashboardWidgets: [{ id: 'stats', title: 'Stats', permission: 'setting:manage' }],
    }, docs);
    const typoReport = certifyPluginPackage(typo);
    expect(typoReport.checks.some((c) => c.id === 'widget-permissions' && c.status === 'warn' && c.message.includes('setting:manage'))).toBe(true);

    const known = pluginDir('widget-known', {
      ...full,
      slug: 'widget-known',
      dashboardWidgets: [
        { id: 'stats', title: 'Stats', permission: 'settings:manage' },
        { id: 'things', title: 'Things', permission: 'widget-known:manage-things' },
        { id: 'open', title: 'Open' },
      ],
    }, docs);
    const knownReport = certifyPluginPackage(known);
    expect(knownReport.checks.some((c) => c.id === 'widget-permissions' && c.status === 'warn')).toBe(false);
  });

  it('fails a reserved slug and a package plugin:check refuses', async () => {
    const reserved = pluginDir('reserved', { ...full, slug: 'auth' }, docs);
    expect(certifyPluginPackage(reserved).grade).toBe('not-ready');
    const bad = pluginDir('bad', { ...full, slug: 'bad-one', permissions: ['everything'] }, docs);
    expect(certifyPluginPackage(bad).grade).toBe('not-ready');
    await expect(runCli(['plugin:certify', bad])).rejects.toThrow(/not-ready|everything/i);
  });

  it('warns on high-risk permissions and secrets without hosts', () => {
    const dir = pluginDir('risky', { ...full, slug: 'risky-one', permissions: ['payments:refund', 'secrets:read'], secrets: [{ name: 'k', label: 'K' }] }, docs);
    const report = certifyPluginPackage(dir);
    expect(report.checks.some((c) => c.id === 'permissions' && c.status === 'warn' && c.message.includes('payments:refund'))).toBe(true);
    expect(report.checks.some((c) => c.id === 'secrets' && c.status === 'warn')).toBe(true);
  });
});

describe('plugin:types (136)', () => {
  it('generates settings, model, permission and declaration types from the manifest', () => {
    const parsed = PluginManifestSchema.parse(full);
    const dts = generatePluginTypes(parsed);
    expect(dts).toContain("export type CertOnePermission = 'shortcodes' | 'models:own' | 'admin:page';");
    expect(dts).toContain('greeting: string;');
    expect(dts).toContain('count: number;');
    expect(dts).toContain("mode: 'a' | 'b';");
    expect(dts).toContain('export interface ThingRecord');
    expect(dts).toContain('title: string;');
    expect(dts).toContain('price: number | null;');
    expect(dts).toContain("state: 'open' | 'done';");
    expect(dts).toContain("tags: Array<'x' | 'y'> | null;");
    expect(dts).toContain('export interface ThingInput');
    expect(dts).toContain("export type CertOneCapability = 'cert-one:manage-things';");
    expect(dts).toContain("export type CertOneSecret = 'api-key';");
    expect(dts).toContain("export type CertOneAction = 'cert-one/thing_saved';");
    expect(dts).toContain("import type { MayoPlugin, MayoPluginContext } from 'mayocms/plugin';");
  });

  it('CLI writes mayo-plugin.d.ts into the plugin folder', async () => {
    const dir = pluginDir('types', full, docs);
    const out = await runCli(['plugin:types', dir]);
    expect(out).toContain('mayo-plugin.d.ts');
    expect(existsSync(join(dir, 'mayo-plugin.d.ts'))).toBe(true);
    expect(readFileSync(join(dir, 'mayo-plugin.d.ts'), 'utf8')).toContain('ThingRecord');
  });
});

describe('rate-limit headers + OpenAPI 429', () => {
  it('answers RateLimit-* on pass and on 429, keeping the tightest budget', async () => {
    resetRateLimiters();
    const run = async (mw: ReturnType<typeof createRateLimiter>, headers: Record<string, string>) => {
      const res: any = {
        locals: {},
        setHeader(k: string, v: string) { headers[k] = v; },
        status(code: number) { this.code = code; return this; },
        json() { return this; },
      };
      let nexted = false;
      await mw({ ip: '203.0.113.9', socket: {} } as any, res, () => { nexted = true; });
      return { res, nexted };
    };
    const wide = createRateLimiter({ name: 'r9-wide', max: 100, windowMs: 60_000 });
    const tight = createRateLimiter({ name: 'r9-tight', max: 1, windowMs: 60_000 });
    const headers: Record<string, string> = {};
    // Both limiters share one response in a real stack; simulate with one res.
    const shared: any = {
      locals: {},
      setHeader(k: string, v: string) { headers[k] = v; },
      status(code: number) { this.code = code; return this; },
      json() { return this; },
    };
    await wide({ ip: '203.0.113.9', socket: {} } as any, shared, () => {});
    await tight({ ip: '203.0.113.9', socket: {} } as any, shared, () => {});
    expect(headers['RateLimit-Limit']).toBe('1');
    expect(headers['RateLimit-Remaining']).toBe('0');
    expect(Number(headers['RateLimit-Reset'])).toBeGreaterThan(0);
    const second = await run(tight, headers);
    expect(second.nexted).toBe(false);
    expect(second.res.code).toBe(429);
    expect(headers['Retry-After']).toBeTruthy();
    expect(headers['RateLimit-Remaining']).toBe('0');
  });

  it('OpenAPI documents 429 only on rate-limited operations', () => {
    const doc = buildOpenApi() as any;
    expect(doc.components.responses.TooManyRequests).toBeTruthy();
    const limited = Object.values(doc.paths).flatMap((m: any) => Object.values(m)).filter((op: any) => op.responses?.['429']);
    expect(limited.length).toBeGreaterThan(5);
    const health = doc.paths['/api/v1/health']?.get;
    if (health) expect(health.responses['429']).toBeUndefined();
  });
});
