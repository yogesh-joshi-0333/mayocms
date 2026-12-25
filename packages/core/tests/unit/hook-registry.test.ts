import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const srcDir = resolve(__dirname, '../../src');
const inventory = readFileSync(resolve(__dirname, '../../../../docs/plugins/hook-inventory.md'), 'utf8');
const typesSrc = readFileSync(join(srcDir, 'server/plugin-api.ts'), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(e)) out.push(p);
  }
  return out;
}

function emittedHooks(): string[] {
  const names = new Set<string>();
  const re = /(?:fireHook|hooks\.emit\w*)\(\s*['"]([a-z_]+)['"]/g;
  for (const f of walk(join(srcDir, 'server'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(re)) names.add(m[1]!);
  }
  return [...names].sort();
}

describe('hook registry (JOB-EVT-001)', () => {
  const hooks = emittedHooks();

  it('finds the emitted hooks', () => {
    expect(hooks.length).toBeGreaterThan(20);
  });

  it('every emitted hook has a payload type in MayoActionPayloads', () => {
    const missing = hooks.filter((h) => !new RegExp(`^\\s+${h}:`, 'm').test(typesSrc));
    expect(missing).toEqual([]);
  });

  it('every emitted hook is documented in docs/plugins/hook-inventory.md', () => {
    const missing = hooks.filter((h) => !inventory.includes(`\`${h}\``));
    expect(missing).toEqual([]);
  });
});

describe('fireHook payload schemas (JOB-EVT-001)', () => {
  it('every fireHook name has a schema', async () => {
    const { HOOK_SCHEMAS } = await import('../../src/server/services/plugins/core-hooks.js');
    const names = new Set<string>();
    for (const f of walk(join(srcDir, 'server')))
      for (const m of readFileSync(f, 'utf8').matchAll(/fireHook\(\s*'([a-z_]+)'/g)) names.add(m[1]!);
    expect([...names].filter((n) => !HOOK_SCHEMAS[n])).toEqual([]);
  });

  it('rejects a malformed payload and unknown names in tests', async () => {
    const { fireHook } = await import('../../src/server/services/plugins/core-hooks.js');
    expect(() => fireHook('delete_comment', { commentId: 1 })).toThrow(/bad payload/);
    expect(() => fireHook('nope_hook', {})).toThrow(/no payload schema/);
    expect(() => fireHook('delete_comment', { commentId: 'a', postId: 'b' })).not.toThrow();
  });
});
