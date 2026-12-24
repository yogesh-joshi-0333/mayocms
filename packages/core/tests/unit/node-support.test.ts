import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkSystemHealth } from '../../src/server/services/installer/health-check.js';

const core = resolve(import.meta.dirname, '..', '..');
const root = resolve(core, '..', '..');
const pkg = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { engines: { node: string }; dependencies: Record<string, string> };
const VERSIONS = { 'v22.20.0': false, 'v24.10.0': false, 'v24.11.0': true, 'v24.24.0': true, 'v25.9.0': false, 'v26.12.0': false, 'v26.13.0': true, 'v27.0.0': false };

describe('supported Node.js versions', () => {
  const real = process.version;
  afterEach(() => void Object.defineProperty(process, 'version', { value: real, configurable: true }));

  it('are the same in every package.json', () => {
    for (const file of [join(root, 'package.json'), join(core, 'package.json'), join(root, 'packages', 'create-mayo', 'package.json')]) {
      expect(pkg(file).engines.node, file).toBe('^24.11.0 || ^26.13.0');
    }
  });

  it('are the same in the setup wizard and the start check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-node-'));
    const script = readFileSync(join(root, 'scripts', 'check-node.cjs'), 'utf8');
    for (const [version, ok] of Object.entries(VERSIONS)) {
      Object.defineProperty(process, 'version', { value: version, configurable: true });
      expect(checkSystemHealth(dir).isNodeSupported, version).toBe(ok);
      const fake = `Object.defineProperty(process.versions, 'node', { value: '${version.slice(1)}' });\n`;
      expect(spawnSync(process.execPath, ['-e', fake + script]).status, version).toBe(ok ? 0 : 1);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('the built site', () => {
  it('imports only packages that Mayo declares, so a fresh install always has them', () => {
    const declared = new Set(['mayocms', ...Object.keys(pkg(join(core, 'package.json')).dependencies)]);
    const dir = join(core, 'dist', 'client', 'server');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mjs'));
    expect(files.length).toBeGreaterThan(0);
    const missing = new Set<string>();
    for (const file of files) {
      const code = readFileSync(join(dir, file), 'utf8');
      for (const [, name] of code.matchAll(/^\s*(?:import|export)\b[^'"\n;]*['"]([^'"./#][^'"]*)['"]/gm)) {
        if (name!.startsWith('node:') || builtinModules.includes(name!)) continue;
        const parts = name!.split('/');
        const base = name!.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
        if (!declared.has(base)) missing.add(base);
      }
    }
    expect([...missing]).toEqual([]);
  });
});
