import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The plugin and theme reference pages must list everything the code offers, so they cannot drift.
// The lists below are read from the source files, not typed by hand.
const core = resolve(import.meta.dirname, '../..');
const src = join(core, 'src');
const docsDir = join(core, '..', '..', 'docs', 'site', 'src', 'content', 'docs');
const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8');
const doc = (...parts: string[]) => read(docsDir, ...parts);
const missingFrom = (text: string, names: string[]) => names.filter((n) => !text.includes('`' + n + '`'));

function sourceFiles(): string[] {
  return readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(tsx?|astro)$/.test(f) && !/\.test\.tsx?$/.test(f));
}

function quotedList(text: string, start: RegExp): string[] {
  const from = text.search(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const body = text.slice(from, text.indexOf(']', from));
  return [...body.matchAll(/'([A-Za-z0-9_:]+)'/g)].map((m) => m[1]!);
}

// A plugin can only listen to names that `hooks:<name>` accepts (lowercase, digits, `_`).
const listenable = (name: string) => /^[a-z0-9_]+$/.test(name);

// Core actions and filters, read from the code that fires them.
function coreHooks(): { actions: Set<string>; filters: Set<string> } {
  const actions = new Set<string>();
  const filters = new Set<string>();
  for (const file of sourceFiles()) {
    const text = read(src, file);
    for (const m of text.matchAll(/\b(?:fireHook|hooks\.emit)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(m[1]!);
    // Payment hooks are queued: enqueueHook(sql, orderId, plugin, '<name>', payload).
    for (const m of text.matchAll(/\benqueueHook\([^;'"]*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(m[1]!);
    // record_* hooks are fired through announce('<name>', ...) in model-service.ts.
    for (const m of text.matchAll(/\bannounce\(\s*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(m[1]!);
    // activated_plugin / deactivated_plugin are emitted with a ternary.
    for (const m of text.matchAll(/\bhooks\.emit\(\s*\w+\s*\?\s*['"]([a-z_]+)['"]\s*:\s*['"]([a-z_]+)['"]/g)) actions.add(m[1]!).add(m[2]!);
    for (const m of text.matchAll(/\b(?:filters\s*\.apply(?:<[^>]*>)?|applyThemeFilter|applyFilters?)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) filters.add(m[1]!);
  }
  // afterFormSubmit is the built-in form-builder's internal event (camelCase, so no plugin can request it).
  return { actions, filters };
}

const exactPermissions = () => quotedList(read(src, 'server', 'services', 'plugins', 'plugin-permissions.ts'), /export const PLUGIN_EXACT_PERMISSIONS[^=]*= \[/);
const section = (text: string, from: string, to: string) => {
  const a = text.indexOf(from);
  expect(a).toBeGreaterThanOrEqual(0);
  return text.slice(a, text.indexOf(to, a + from.length));
};
// docs/extension-api.md is the contract file (AGENTS.md); src/server/plugin-api.ts is the `mayocms/plugin` types.
const contract = () => read(core, '..', '..', 'docs', 'extension-api.md');
const pluginTypes = () => read(src, 'server', 'plugin-api.ts');

describe('plugin and theme reference docs', () => {
  it('list every exact plugin permission', () => {
    const perms = exactPermissions();
    expect(perms.length).toBeGreaterThan(20);
    expect(missingFrom(doc('reference', 'plugin-api.mdx'), perms)).toEqual([]);
  });

  it('list every core action and filter a plugin can listen to', () => {
    const { actions, filters } = coreHooks();
    const page = doc('plugins', 'hooks-and-filters.mdx');
    expect(actions.size).toBeGreaterThan(20);
    expect(actions.has('payment_succeeded')).toBe(true);
    expect(filters.size).toBeGreaterThan(4);
    expect(missingFrom(page, [...actions].filter(listenable).sort())).toEqual([]);
    expect(missingFrom(page, [...filters].filter(listenable).sort())).toEqual([]);
  });

  it('docs/extension-api.md lists every exact permission in its permission table (§1.3)', () => {
    const table = section(contract(), '### 1.3 Permissions', '### 1.4 ');
    expect(missingFrom(table, exactPermissions())).toEqual([]);
  });

  it('docs/extension-api.md lists every core action and filter', () => {
    const { actions, filters } = coreHooks();
    expect(actions.has('record_created')).toBe(true);
    expect(actions.has('activated_plugin')).toBe(true);
    expect(filters.has('pre_comment_approved')).toBe(true);
    const text = contract();
    expect(missingFrom(text, [...actions, ...filters].filter(listenable).sort())).toEqual([]);
  });

  it('the mayocms/plugin types accept every exact permission, core action and core filter', () => {
    const types = pluginTypes();
    const permBlock = section(types, 'export type MayoPermission =', ';\n');
    expect(exactPermissions().filter((p) => !permBlock.includes(`'${p}'`))).toEqual([]);
    const payloads = section(types, 'export interface MayoActionPayloads {', '\n}\n');
    const typedActions = new Set([...payloads.matchAll(/^\s+([a-z_]+)\??:/gm)].map((m) => m[1]!));
    const { actions, filters } = coreHooks();
    expect([...actions].filter(listenable).filter((a) => !typedActions.has(a)).sort()).toEqual([]);
    const filterNames = section(types, 'export type MayoFilterName =', ';\n');
    const filterOverloads = section(types, '  filters: {', '\n  };');
    expect([...filters].filter(listenable).filter((f) => !filterNames.includes(`'${f}'`) && !filterOverloads.includes(`'${f}'`)).sort()).toEqual([]);
  });

  it('list every model field type and plugin post type field type', () => {
    const page = doc('plugins', 'content-and-models.mdx');
    const modelTypes = quotedList(read(src, 'server', 'services', 'schema', 'model-ddl.ts'), /export const MODEL_FIELD_TYPES = \[/);
    const contentTypes = quotedList(read(src, 'server', 'services', 'plugins', 'plugin-content.ts'), /const FIELD_TYPES = \[/);
    expect(modelTypes.length).toBeGreaterThan(10);
    expect(contentTypes.length).toBeGreaterThan(5);
    expect(missingFrom(page, modelTypes)).toEqual([]);
    expect(missingFrom(page, contentTypes)).toEqual([]);
  });

  it('list every theme API function', () => {
    const api = read(src, 'server', 'theme-api.ts');
    const fns = new Set([...api.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]!));
    for (const m of api.matchAll(/^export \{([^}]+)\}/gm)) {
      for (const part of m[1]!.split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()!;
        if (/^[a-z]\w*$/.test(name)) fns.add(name);
      }
    }
    const pages = ['astro.mdx', 'data-api.mdx', 'index.mdx', 'html-templates.mdx'].map((p) => doc('themes', p)).join('\n');
    expect(fns.size).toBeGreaterThan(15);
    expect([...fns].sort().filter((f) => !pages.includes(f + '('))).toEqual([]);
  });
  it('ctx table in extension-api.md lists every ctx member of plugin-runner.cjs', () => {
    const runner = read(src, 'server', 'services', 'shared', 'plugin-runner.cjs');
    const start = runner.indexOf('const ctx = Object.freeze({');
    expect(start).toBeGreaterThan(0);
    const body = runner.slice(start, runner.indexOf('\n});', start));
    const members: string[] = [];
    let group = '';
    for (const line of body.split('\n')) {
      const g = /^ {2}(\w+): Object\.freeze\(\{/.exec(line);
      if (g) group = g[1]!;
      else if (/^ {2}\w+: /.test(line) || /^ {2}\w+\(/.test(line)) group = '';
      const top = /^ {2}(createRouter|mountApiRouter)\b/.exec(line);
      if (top) members.push(top[1]!);
      const m = /^ {4}(\w+)\s*[:(]/.exec(line);
      if (m && group) members.push(group + '.' + m[1]);
    }
    expect(members.length).toBeGreaterThan(40);
    const table = section(contract(), '| `ctx` member |', '\n\n');
    expect(members.filter((m) => !table.includes(m))).toEqual([]);
  });
});

describe('REST API reference', () => {
  it('lists every group mounted under /api/v1', () => {
    const api = read(src, 'server', 'routes', 'api.ts');
    const groups = new Set<string>();
    for (const m of api.matchAll(/router\.use\(\s*(\[[^\]]*\]|'[^']*')\s*,\s*[A-Za-z]+Router\(/g)) {
      for (const g of m[1]!.matchAll(/'(\/[a-z-]+)'/g)) groups.add(g[1]!);
    }
    expect(groups.size).toBeGreaterThan(15);
    const text = doc('reference', 'rest-api.mdx');
    const missing = [...groups].filter((g) => !text.includes('`/api/v1' + g + '`'));
    expect(missing).toEqual([]);
  });

  it('states who may upload server-code themes the way the route checks it', () => {
    const route = read(src, 'server', 'routes', 'themes.ts');
    expect(route).toContain("user.roleId === 'super-admin'");
    const api = readFileSync(join(core, '..', '..', 'docs', 'extension-api.md'), 'utf8');
    const row = api.split('\n').find((l) => l.startsWith('| `type` | `template`')) ?? '';
    expect(row).toContain('super-admin');
    expect(row).not.toContain('needs `plugins:manage`');
  });

  it('documents that an option never saved reads as null', () => {
    const api = readFileSync(join(core, '..', '..', 'docs', 'extension-api.md'), 'utf8');
    expect(api).toContain('reads as `null`');
    expect(api).not.toContain('reads as `undefined`');
  });
});
