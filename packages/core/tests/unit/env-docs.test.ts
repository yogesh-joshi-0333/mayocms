import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The configuration page must list every environment variable the server reads.
const core = resolve(import.meta.dirname, '../..');
const src = join(core, 'src');
const doc = readFileSync(join(core, '..', '..', 'docs', 'site', 'src', 'content', 'docs', 'develop', 'configuration.mdx'), 'utf8');

// Internal or owner-pending: MAYO_SUPERVISED is set by the supervisor for its child; Razorpay is not released yet.
const notDocumented = new Set(['MAYO_SUPERVISED', 'VERCEL', 'AWS_LAMBDA_FUNCTION_NAME', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']);

function readVars(): string[] {
  const vars = new Set<string>();
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
  for (const file of files) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const m of text.matchAll(/\b(?:process\.env|env)\??\.([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]!);
  }
  const schema = readFileSync(join(src, 'server', 'config', 'env.ts'), 'utf8');
  for (const m of schema.matchAll(/^ {2}([A-Z][A-Z0-9_]+): z\./gm)) vars.add(m[1]!);
  return [...vars].filter((v) => !notDocumented.has(v)).sort();
}

describe('configuration docs', () => {
  it('lists every environment variable the server reads', () => {
    const vars = readVars();
    expect(vars.length).toBeGreaterThan(30);
    expect(vars.filter((v) => !doc.includes('`' + v + '`'))).toEqual([]);
  });
});
