import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript file outside the package
import { deployVercel } from '../../../../scripts/deploy-vercel.mjs';

function fakeVercel(existing: string[]) {
  const names = new Set(existing);
  const calls: { args: string[]; input?: string }[] = [];
  const run = (args: string[], options?: { input?: string }) => {
    calls.push({ args, input: options?.input });
    const [a, b] = args;
    if (a === 'env' && b === 'ls') return { code: 0, stdout: ['Name  Value  Environments', ...[...names].map((n) => `${n}  Encrypted  Production`)].join('\n') };
    if (a === 'env' && b === 'add') names.add(args[2]);
    if (a === 'integration') names.add('DATABASE_URL');
    if (a === 'blob') names.add('BLOB_READ_WRITE_TOKEN');
    if (a === 'deploy') return { code: 0, stdout: 'Production: https://x.vercel.app\n' };
    return { code: 0, stdout: '' };
  };
  return { run, calls };
}

describe('deploy-vercel script', () => {
  it('makes the secrets before the first deployment and never prints them, except the setup code once', () => {
    const { run, calls } = fakeVercel([]);
    let n = 0;
    const lines: string[] = [];
    const result = deployVercel(run, { project: 'p', log: (l: string) => lines.push(l), makeSecret: () => `secret-${++n}` });
    const kinds = calls.map((c) => c.args.slice(0, 2).join(' '));
    expect(kinds.indexOf('deploy --prod')).toBe(kinds.length - 1);
    expect(kinds.filter((k) => k === 'env add')).toHaveLength(3);
    expect(kinds).toContain('integration add');
    expect(kinds).toContain('blob create-store');
    for (const c of calls.filter((x) => x.args[1] === 'add' && x.args[0] === 'env')) {
      expect(c.input).toMatch(/^secret-\d$/);
      expect(c.args.join(' ')).not.toContain('secret-');
    }
    const text = lines.join('\n');
    expect(text).toContain(`Setup code`);
    expect(text).toContain(result.setupCode);
    expect(text).not.toContain('secret-2');
    expect(text).not.toContain('secret-3');
    expect(result.address).toBe('https://x.vercel.app');
  });

  it('a second run changes nothing and keeps an existing MAYO_SECRET_KEY', () => {
    const { run, calls } = fakeVercel(['DATABASE_URL', 'BLOB_READ_WRITE_TOKEN', 'MAYO_SETUP_TOKEN', 'CRON_SECRET', 'MAYO_SECRET_KEY']);
    const result = deployVercel(run, { log: () => {} });
    expect(result.changed).toBe(false);
    expect(calls.map((c) => c.args[0])).toEqual(['whoami', 'link', 'env']);
  });

  it('adds only what is missing and refuses when not signed in', () => {
    const { run, calls } = fakeVercel(['POSTGRES_URL', 'BLOB_STORE_ID', 'MAYO_SECRET_KEY']);
    deployVercel(run, { log: () => {} });
    expect(calls.filter((c) => c.args[0] === 'env' && c.args[1] === 'add').map((c) => c.args[2])).toEqual(['MAYO_SETUP_TOKEN', 'CRON_SECRET']);
    expect(calls.some((c) => c.args[0] === 'integration' || c.args[0] === 'blob')).toBe(false);
    expect(() => deployVercel(() => ({ code: 1, stdout: '' }), { log: () => {} })).toThrow(/vercel login/);
  });
});
