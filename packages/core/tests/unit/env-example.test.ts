import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// .env.example must mention every environment variable the server reads, so people copying it see all options.
const core = resolve(import.meta.dirname, '../..');
const src = join(core, 'src');
const example = readFileSync(join(core, '.env.example'), 'utf8');

// MAYO_SUPERVISED is set by the supervisor for its child; MAYO_SITE_DIR must be set in the shell, not in .env;
// Razorpay (and PAYMENTS_PROVIDER, which only matters once it exists) is not released yet.
const notListed = new Set([
  'MAYO_SUPERVISED',
  'MAYO_SITE_DIR',
  'PAYMENTS_PROVIDER',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
]);

function readVars(): string[] {
  const vars = new Set<string>();
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
  for (const file of files) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const m of text.matchAll(/\b(?:process\.env|env)\??\.([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]!);
  }
  const schema = readFileSync(join(src, 'server', 'config', 'env.ts'), 'utf8');
  for (const m of schema.matchAll(/^ {2}([A-Z][A-Z0-9_]+): z\./gm)) vars.add(m[1]!);
  return [...vars].filter((v) => !notListed.has(v)).sort();
}

describe('.env.example', () => {
  it('mentions every environment variable the server reads', () => {
    const vars = readVars();
    expect(vars.length).toBeGreaterThan(30);
    expect(vars.filter((v) => !new RegExp('^#?\\s*' + v + '=', 'm').test(example))).toEqual([]);
  });
});
