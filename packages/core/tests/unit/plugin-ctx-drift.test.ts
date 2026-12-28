import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PLUGIN_EXACT_PERMISSIONS, PLUGIN_PERMISSION_PATTERNS } from '../../src/server/services/plugins/plugin-permissions.js';
import { PluginManifestSchema } from '../../src/server/services/plugins/plugin-loader.js';
import { ThemeManifestSchema } from '../../src/server/services/themes/theme-service.js';

// #136 drift check: the sandboxed ctx (plugin-runner.cjs), the host RPC table
// (plugin-loader.ts), the published types (plugin-api.ts) and the permission /
// manifest catalogues must describe the same API. Reverse direction of
// reference-docs.test.ts (which checks docs list what the code offers).
const core = resolve(import.meta.dirname, '../..');
const repo = resolve(core, '../..');
const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8');
const runner = () => read(core, 'src/server/services/shared/plugin-runner.cjs');
const types = () => read(core, 'src/server/plugin-api.ts');
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();

/** `group.method` (and top-level functions) of the runner's frozen ctx object. */
function runnerCtxMembers(): string[] {
  const text = runner();
  const body = text.slice(text.indexOf('const ctx = Object.freeze({'), text.indexOf('\n});', text.indexOf('const ctx = Object.freeze({')));
  const members: string[] = [];
  let group = '';
  for (const line of body.split('\n')) {
    const g = /^ {2}(\w+): Object\.freeze\(\{/.exec(line);
    if (g) group = g[1]!;
    else if (/^ {2}\w+:/.test(line)) {
      group = '';
      members.push(/^ {2}(\w+):/.exec(line)![1]!);
    }
    const m = /^ {4}(\w+)\s*:/.exec(line);
    if (m && group) members.push(`${group}.${m[1]}`);
  }
  return sorted(members);
}

/** Same, from the MayoPluginContext interface in the published types. */
function typedCtxMembers(): string[] {
  const text = types();
  const start = text.indexOf('export interface MayoPluginContext {');
  const body = text.slice(start, text.indexOf('\n}\n', start));
  const members: string[] = [];
  let group = '';
  for (const line of body.split('\n')) {
    const single = /^ {2}(\w+): \{ (\w+)\(/.exec(line);
    if (single) members.push(`${single[1]}.${single[2]}`);
    const g = /^ {2}(\w+): \{/.exec(line);
    if (g) {
      group = g[1]!;
      continue;
    }
    if (/^ {2}\};/.test(line)) group = '';
    const top = /^ {2}(\w+)\(/.exec(line);
    if (top && !group) members.push(top[1]!);
    const m = /^ {4}(\w+)(?:<[^>]*>)?\s*[:(]/.exec(line);
    if (m && group) members.push(`${group}.${m[1]}`);
  }
  return sorted(members);
}

function interfaceKeys(name: string): string[] {
  const text = types();
  const start = text.indexOf(`export interface ${name} {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const body = text.slice(start, text.indexOf('\n}\n', start));
  return sorted([...body.matchAll(/^ {2}(\w+)\??[:(]/gm)].map((m) => m[1]!));
}

describe('#136 ctx typings drift check', () => {
  it('published ctx types name exactly the members the runner builds', () => {
    expect(runnerCtxMembers().length).toBeGreaterThan(50);
    expect(typedCtxMembers()).toEqual(runnerCtxMembers());
  });

  it('every host RPC method the runner calls is handled by the host, and vice versa', () => {
    const called = sorted([...runner().matchAll(/callHostApi\('([a-zA-Z.]+)'/g)].map((m) => m[1]!));
    const loader = read(core, 'src/server/services/plugins/plugin-loader.ts');
    const handled = sorted([...loader.matchAll(/method === '([a-zA-Z.]+)'/g)].map((m) => m[1]!));
    expect(called.length).toBeGreaterThan(30);
    expect(handled).toEqual(called);
  });

  it('MayoPermission covers the exact catalogue and every patterned permission', () => {
    const text = types();
    const block = text.slice(text.indexOf('export type MayoPermission ='), text.indexOf(';\n', text.indexOf('export type MayoPermission =')));
    const exact = sorted([...block.matchAll(/'([a-z][a-z0-9:-]*)'/g)].map((m) => m[1]!));
    expect(exact).toEqual(sorted(PLUGIN_EXACT_PERMISSIONS));
    const patterns = sorted([...block.matchAll(/`([a-z]+:[a-z]*:?)\$\{string\}`/g)].map((m) => m[1]!));
    expect(patterns).toEqual(sorted(PLUGIN_PERMISSION_PATTERNS));
  });

  it('MayoPluginManifest names every field the manifest schema accepts', () => {
    expect(interfaceKeys('MayoPluginManifest')).toEqual(sorted(Object.keys(PluginManifestSchema.shape)));
  });

  it('plugin setting field types include password (stored as a secret)', () => {
    const text = types();
    const block = text.slice(text.indexOf('export interface PluginSettingField {'), text.indexOf('\n}\n', text.indexOf('export interface PluginSettingField {')));
    expect(block).toContain("'password'");
  });

  it('route response type includes redirect(), which the runner provides', () => {
    expect(runner()).toContain('redirect(url)');
    expect(interfaceKeys('MayoRouteResponse')).toContain('redirect');
  });

  it('save_post / transition payload types carry actorId and source, title optional', () => {
    const text = types();
    const save = /save_post: \{([^}]*)\}/.exec(text)![1]!;
    const transition = /transition_post_status: \{([^}]*)\}/.exec(text)![1]!;
    for (const payload of [save, transition]) {
      expect(payload).toContain('actorId');
      expect(payload).toContain('source');
    }
    expect(save).toContain('title?:');
  });

  it('hook inventory marks wp_nav_menu_items available (it is applied in code)', () => {
    const inventory = read(repo, 'docs/plugins/hook-inventory.md');
    const line = inventory.split('\n').find((l) => l.includes('wp_nav_menu_items')) ?? '';
    expect(line).toContain('✅');
    expect(line).not.toContain('🔜');
  });

  it('theme manifest schema keeps license, tags and screenshots (free themes declare them)', () => {
    const parsed = ThemeManifestSchema.parse({
      slug: 'margin',
      name: 'Margin',
      version: '1.0.0',
      type: 'astro',
      license: 'MIT',
      tags: ['blog'],
      screenshots: ['screenshot.png'],
    });
    expect(parsed.license).toBe('MIT');
    expect(parsed.tags).toEqual(['blog']);
    expect(parsed.screenshots).toEqual(['screenshot.png']);
  });
});
