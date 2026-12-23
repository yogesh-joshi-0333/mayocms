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

describe('plugin and theme reference docs', () => {
  it('list every exact plugin permission', () => {
    const perms = quotedList(read(src, 'server', 'services', 'plugins', 'plugin-permissions.ts'), /const EXACT_PERMISSIONS = new Set\(\[/);
    expect(perms.length).toBeGreaterThan(20);
    expect(missingFrom(doc('reference', 'plugin-api.mdx'), perms)).toEqual([]);
  });

  it('list every core action and filter a plugin can listen to', () => {
    const actions = new Set<string>();
    const filters = new Set<string>();
    for (const file of sourceFiles()) {
      const text = read(src, file);
      for (const m of text.matchAll(/\b(?:fireHook|hooks\.emit)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(m[1]!);
      // Payment hooks are queued: enqueueHook(sql, orderId, plugin, '<name>', payload).
      for (const m of text.matchAll(/\benqueueHook\([^;'"]*['"]([A-Za-z0-9_]+)['"]/g)) actions.add(m[1]!);
      for (const m of text.matchAll(/\b(?:filters\.apply|applyThemeFilter|applyFilters?)\(\s*['"]([A-Za-z0-9_]+)['"]/g)) filters.add(m[1]!);
    }
    const page = doc('plugins', 'hooks-and-filters.mdx');
    expect(actions.size).toBeGreaterThan(20);
    expect(actions.has('payment_succeeded')).toBe(true);
    expect(filters.size).toBeGreaterThan(4);
    expect(missingFrom(page, [...actions].filter(listenable).sort())).toEqual([]);
    expect(missingFrom(page, [...filters].filter(listenable).sort())).toEqual([]);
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
});
