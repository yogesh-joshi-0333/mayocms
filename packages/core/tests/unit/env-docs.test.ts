import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The configuration page must list every environment variable the server reads.
const core = resolve(import.meta.dirname, '../..');
const src = join(core, 'src');
const doc = readFileSync(join(core, '..', '..', 'docs', 'site', 'src', 'content', 'docs', 'develop', 'configuration.mdx'), 'utf8');

// Internal or owner-pending: MAYO_SUPERVISED is set by the supervisor for its child; Razorpay is not released yet.
const notDocumented = new Set(['MAYO_SUPERVISED', 'VERCEL', 'AWS_LAMBDA_FUNCTION_NAME', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']);

function readSourceVars(): string[] {
  const vars = new Set<string>();
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));
  for (const file of files) {
    const text = readFileSync(join(src, file), 'utf8');
    for (const m of text.matchAll(/\b(?:process\.env|env)\??\.([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]!);
  }
  return [...vars].filter((v) => !notDocumented.has(v)).sort();
}

// The repository's own npm scripts read a few more; they are documented in their own section.
function readScriptVars(): string[] {
  const scripts = join(core, '..', '..', 'scripts');
  const vars = new Set<string>();
  for (const file of readdirSync(scripts).filter((f) => /\.(?:mjs|cjs|js)$/.test(f))) {
    const text = readFileSync(join(scripts, file), 'utf8');
    for (const m of text.matchAll(/\b(?:process\.env|env)\??\.([A-Z][A-Z0-9_]+)/g)) vars.add(m[1]!);
  }
  return [...vars].sort();
}

function readServerVars(): string[] {
  const vars = new Set<string>(readSourceVars());
  const schema = readFileSync(join(src, 'server', 'config', 'env.ts'), 'utf8');
  for (const m of schema.matchAll(/^ {2}([A-Z][A-Z0-9_]+): z\./gm)) vars.add(m[1]!);
  return [...vars].filter((v) => !notDocumented.has(v)).sort();
}

describe('configuration docs', () => {
  it('lists every environment variable the server reads', () => {
    const vars = readServerVars();
    expect(vars.length).toBeGreaterThan(30);
    expect(vars.filter((v) => !doc.includes('`' + v + '`'))).toEqual([]);
  });

  it('lists every environment variable the repository scripts read', () => {
    const vars = readScriptVars();
    expect(vars).toContain('CI_POSTGRES_URL');
    expect(vars.filter((v) => !doc.includes('`' + v + '`'))).toEqual([]);
  });
});
