import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPluginPackage } from '../../src/server/services/plugins/package-check.js';
import { certifyPluginPackage } from '../../src/server/services/plugins/plugin-certify.js';
import { generatePluginTypes } from '../../src/server/services/plugins/plugin-types-gen.js';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';

// Plugin-dev leftovers (tasks 136/137/139/155): declared jobs need the
// `schedules` permission or they can never queue/handle, an admin menu that
// points at a page the manifest does not declare is silently hidden, and
// `plugin:types` should name the declared job and dashboard-widget ids.
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-plugin-dev-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function pluginDir(name: string, manifest: Record<string, unknown>): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'index.cjs'), 'module.exports = { register() {} };');
  return dir;
}
const base = { slug: 'job-one', name: 'Job One', version: '1.0.0', entry: 'index.cjs', permissions: [] as string[] };

describe('plugin:check declared jobs (139/137)', () => {
  it('refuses jobs declared without the schedules permission', () => {
    const dir = pluginDir('jobs-no-perm', { ...base, jobs: [{ name: 'remind', description: 'Reminder' }] });
    const report = checkPluginPackage(dir);
    expect(report.ok).toBe(false);
    expect(report.errors.join(' ')).toContain('schedules');
    // Certification stands on the package check, so it is not-ready too.
    expect(certifyPluginPackage(dir).grade).toBe('not-ready');
  });

  it('passes declared jobs with the schedules permission', () => {
    const dir = pluginDir('jobs-with-perm', {
      ...base,
      slug: 'job-two',
      permissions: ['schedules'],
      jobs: [{ name: 'remind', description: 'Reminder' }],
    });
    const report = checkPluginPackage(dir);
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it('warns when an admin menu child points at a model/taxonomy the manifest does not declare', () => {
    const dir = pluginDir('menu-missing-model', {
      ...base,
      slug: 'menu-one',
      permissions: ['admin:page'],
      admin: {
        menu: [
          {
            id: 'main',
            label: 'Main',
            children: [
              { id: 'things', label: 'Things', model: 'thing' },
              { id: 'kinds', label: 'Kinds', taxonomy: 'kind' },
            ],
          },
        ],
        pages: {},
      },
    });
    const report = checkPluginPackage(dir);
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toContain('thing');
    expect(report.warnings.join(' ')).toContain('kind');
  });
});

describe('plugin:types job and widget names (136/139/155)', () => {
  it('generates declared job and dashboard-widget id unions', () => {
    const parsed = PluginManifestSchema.parse({
      ...base,
      slug: 'cert-one',
      permissions: ['schedules'],
      jobs: [{ name: 'remind' }, { name: 'digest' }],
      dashboardWidgets: [
        { id: 'open', title: 'Open' },
        { id: 'revenue', title: 'Revenue', permission: 'settings:manage' },
      ],
    });
    const dts = generatePluginTypes(parsed);
    expect(dts).toContain("export type CertOneJob = 'remind' | 'digest';");
    expect(dts).toContain("export type CertOneDashboardWidget = 'open' | 'revenue';");
  });
});
