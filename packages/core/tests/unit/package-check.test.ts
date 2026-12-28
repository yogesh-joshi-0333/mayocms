import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/server/cli.js';
import AdmZip from 'adm-zip';

// #137 (slice): `mayo plugin:check <dir>` / `mayo theme:check <dir>` validate a
// package folder before packing: manifest schema, permissions, entry file and
// the security scanner, without a site or database. --json for CI.
let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mayo-check-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function pluginDir(name: string, manifest: Record<string, unknown>, code = 'module.exports = { register() {} };'): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest));
  if (code) writeFileSync(join(dir, 'index.cjs'), code);
  return dir;
}
const good = { slug: 'good-one', name: 'Good', version: '1.0.0', entry: 'index.cjs', permissions: ['shortcodes'] };

describe('plugin:check / theme:check', () => {
  it('passes a valid plugin and prints slug, version and permissions', async () => {
    const out = await runCli(['plugin:check', pluginDir('good', good)]);
    expect(out).toContain('good-one');
    expect(out).toContain('1.0.0');
    expect(out).toMatch(/ok/i);
  });

  it('--json reports ok with no errors', async () => {
    const out = await runCli(['plugin:check', pluginDir('good-json', good), '--json']);
    const report = JSON.parse(out) as { ok: boolean; kind: string; slug: string; errors: string[]; warnings: string[] };
    expect(report).toMatchObject({ ok: true, kind: 'plugin', slug: 'good-one', errors: [] });
  });

  it('fails on an unknown permission', async () => {
    const dir = pluginDir('bad-perm', { ...good, slug: 'bad-perm', permissions: ['everything'] });
    await expect(runCli(['plugin:check', dir])).rejects.toThrow(/everything/);
  });

  it('fails when the entry file is missing or escapes the folder', async () => {
    await expect(runCli(['plugin:check', pluginDir('no-entry', { ...good, slug: 'no-entry', entry: 'missing.cjs' })])).rejects.toThrow(/missing\.cjs/);
    await expect(runCli(['plugin:check', pluginDir('escape', { ...good, slug: 'escape', entry: '../outside.cjs' })])).rejects.toThrow(/inside/);
  });

  it('fails when models/content/secrets are declared without their permission', async () => {
    const models = pluginDir('models-no-perm', { ...good, slug: 'models-no-perm', models: [{ slug: 'thing', fields: [] }] });
    await expect(runCli(['plugin:check', models])).rejects.toThrow(/models:own/);
    // Secrets without secrets:read or http:fetch can never be used: a warning, not an error
    // ({{secret:name}} in ctx.http.fetch is a legitimate use without reading the value).
    const secrets = pluginDir('secrets-no-perm', { ...good, slug: 'secrets-no-perm', secrets: [{ name: 'api_key', label: 'API key' }] });
    const report = JSON.parse(await runCli(['plugin:check', secrets, '--json'])) as { ok: boolean; warnings: string[] };
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toContain('secrets:read');
  });

  it('fails on scanner-blocked code, warns (but passes) on unknown manifest keys', async () => {
    const blocked = pluginDir('blocked', { ...good, slug: 'blocked' }, "const fs = require('node:fs'); module.exports = { register() {} };");
    await expect(runCli(['plugin:check', blocked])).rejects.toThrow(/blocked|NO_FS_ACCESS/i);
    const typo = pluginDir('typo', { ...good, slug: 'typo', permisions: [] });
    const out = await runCli(['plugin:check', typo, '--json']);
    const report = JSON.parse(out) as { ok: boolean; warnings: string[] };
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toContain('permisions');
  });

  it('plugin:pack refuses a plugin that fails the check', async () => {
    const dir = pluginDir('pack-bad', { ...good, slug: 'pack-bad', permissions: ['everything'] });
    await expect(runCli(['plugin:pack', dir, '--out', join(root, 'pack-bad.zip')])).rejects.toThrow(/everything/);
  });

  it('plugin:pack ignores dev-only dot folders it never packs, but still blocks packed code', async () => {
    const dir = pluginDir('pack-dotfiles', { ...good, slug: 'pack-dotfiles' });
    mkdirSync(join(dir, '.husky'), { recursive: true });
    writeFileSync(join(dir, '.husky', 'hook.js'), "const fs = require('fs'); module.exports = fs;");
    writeFileSync(join(dir, '.eslintrc.cjs'), "const fs = require('fs'); module.exports = fs;");
    const out = join(root, 'pack-dotfiles.zip');
    expect(await runCli(['plugin:pack', dir, '--out', out])).toContain('pack-dotfiles');
    const names = new AdmZip(out).getEntries().map((e) => e.entryName);
    expect(names.some((n) => n.includes('.husky') || n.includes('.eslintrc'))).toBe(false);
    expect(names).toContain('pack-dotfiles/index.cjs');
    // The same blocked code in a file that IS packed still fails the check.
    const bad = pluginDir('pack-dotfiles-bad', { ...good, slug: 'pack-dotfiles-bad' }, "const fs = require('node:fs'); module.exports = { register() {} };");
    mkdirSync(join(bad, '.husky'), { recursive: true });
    writeFileSync(join(bad, '.husky', 'hook.js'), "const fs = require('fs');");
    await expect(runCli(['plugin:pack', bad, '--out', join(root, 'pack-dotfiles-bad.zip')])).rejects.toThrow(/NO_FS_ACCESS/);
  });

  it('passes a valid theme, fails a theme with a bad manifest', async () => {
    const dir = join(root, 'theme-good');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({ slug: 'theme-good', name: 'Theme', version: '1.0.0', type: 'template', license: 'MIT', tags: ['blog'] }));
    writeFileSync(join(dir, 'index.html'), '<h1>{{content}}</h1>');
    expect(await runCli(['theme:check', dir])).toMatch(/ok/i);
    const bad = join(root, 'theme-bad');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'theme.json'), JSON.stringify({ slug: 'Bad Slug!', name: 'Theme', version: '1.0.0' }));
    await expect(runCli(['theme:check', bad])).rejects.toThrow(/slug/i);
    // A compiled theme scans blocked by design: warning, not a failed check.
    const ssr = join(root, 'theme-ssr');
    mkdirSync(join(ssr, 'server'), { recursive: true });
    writeFileSync(join(ssr, 'theme.json'), JSON.stringify({ slug: 'theme-ssr', name: 'SSR', version: '1.0.0', type: 'astro-ssr', entry: 'server/entry.mjs' }));
    writeFileSync(join(ssr, 'server', 'entry.mjs'), "import fs from 'node:fs'; export default fs;");
    const report = JSON.parse(await runCli(['theme:check', ssr, '--json'])) as { ok: boolean; warnings: string[] };
    expect(report.ok).toBe(true);
    expect(report.warnings.join(' ')).toMatch(/signature|confirmation/);
  });
});
