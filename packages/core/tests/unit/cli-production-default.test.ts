import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyProductionDefault } from '../../src/server/cli.js';

const saved = process.env.NODE_ENV;
const dirs: string[] = [];
function site(env?: string): string {
  const d = mkdtempSync(join(tmpdir(), 'mayo-prod-'));
  dirs.push(d);
  if (env !== undefined) writeFileSync(join(d, '.env'), env);
  return d;
}
afterEach(() => {
  if (saved === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = saved;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('mayo start default environment', () => {
  it('defaults to production when nothing sets NODE_ENV', () => {
    delete process.env.NODE_ENV;
    expect(applyProductionDefault(site('PORT=4444\n'))).toBe(true);
    expect(process.env.NODE_ENV).toBe('production');
  });
  it('respects the shell and the .env file', () => {
    process.env.NODE_ENV = 'development';
    expect(applyProductionDefault(site())).toBe(false);
    expect(process.env.NODE_ENV).toBe('development');
    delete process.env.NODE_ENV;
    expect(applyProductionDefault(site('NODE_ENV=development\n'))).toBe(false);
    expect(process.env.NODE_ENV).toBeUndefined();
  });
});
