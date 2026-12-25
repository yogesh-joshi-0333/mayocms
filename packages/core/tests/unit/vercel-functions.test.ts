import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain JavaScript files outside the package
import { configure, missingSettings } from '../../../../api/_boot.mjs';
// @ts-expect-error plain JavaScript files outside the package
import indexHandler from '../../../../api/index.mjs';
// @ts-expect-error plain JavaScript files outside the package
import cronHandler from '../../../../api/cron.mjs';

function fakeResponse() {
  const out = { statusCode: 200, body: '', headers: {} as Record<string, string> };
  return Object.assign(out, {
    setHeader: (k: string, v: string) => void (out.headers[k.toLowerCase()] = v),
    end: (text?: string) => void (out.body = text ?? ''),
  });
}

const saved = { url: process.env.DATABASE_URL, token: process.env.MAYO_SETUP_TOKEN, demo: process.env.MAYO_DEMO, cron: process.env.CRON_SECRET };
afterEach(() => {
  for (const [key, value] of [['DATABASE_URL', saved.url], ['MAYO_SETUP_TOKEN', saved.token], ['MAYO_DEMO', saved.demo], ['CRON_SECRET', saved.cron]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Vercel functions', () => {
  it('names what is missing, in words the person deploying can act on', () => {
    expect(missingSettings({})).toHaveLength(1);
    expect(missingSettings({ DATABASE_URL: 'postgres://x' })).toEqual([]); // a site set up beforehand needs no setup code
    expect(missingSettings({ MAYO_DEMO: '1' })).toEqual([]); // demo: a file database that does not last
    expect(missingSettings({}).join()).toContain('SQLite');
  });

  it('sets what Vercel needs, and never overrides a value the owner set', () => {
    const env: Record<string, string> = { DATABASE_URL: 'postgres://x', BLOB_STORE_ID: 'store_AbC' };
    configure(env);
    expect(env).toMatchObject({ DATABASE_CLIENT: 'postgres', STORAGE_PROVIDER: 'vercel-blob', MAYO_SHARED_STATE: 'db', MAYO_PACKAGES_READONLY: '1', TRUST_PROXY: '1', MAX_UPLOAD_SIZE_MB: '4' });
    const withKey: Record<string, string> = { DATABASE_URL: 'postgres://x', MAYO_SECRET_KEY: 'k'.repeat(40) };
    configure(withKey); // added themes and plugins can be signed, so they are kept in the database
    expect(withKey.MAYO_PACKAGES_STORE).toBe('db');
    expect(withKey.MAYO_PACKAGES_READONLY).toBeUndefined();
    const own: Record<string, string> = { DATABASE_URL: 'postgres://x', BLOB_STORE_ID: 'store_AbC', STORAGE_PROVIDER: 's3', MAX_UPLOAD_SIZE_MB: '2' };
    configure(own);
    expect(own).toMatchObject({ STORAGE_PROVIDER: 's3', MAX_UPLOAD_SIZE_MB: '2' });
    const noStore: Record<string, string> = { DATABASE_URL: 'postgres://x' };
    configure(noStore);
    expect(noStore.STORAGE_PROVIDER).toBeUndefined();
  });

  it('shows a plain page, never a stack trace, while it is not configured', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.MAYO_DEMO;
    const res = fakeResponse();
    await indexHandler({ headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('DATABASE_URL');
    expect(res.body).not.toMatch(/\bat \S+ \(/); // no stack frames
  });

  it('refuses the cron call without the right secret', async () => {
    process.env.CRON_SECRET = 'cron-secret-value';
    for (const authorization of [undefined, 'Bearer wrong-secret-xxxx', 'cron-secret-value']) {
      const res = fakeResponse();
      await cronHandler({ headers: authorization ? { authorization } : {} }, res);
      expect(res.statusCode).toBe(401);
    }
  });

  it('without a cron secret still answers, and only a lease decides whether work runs', async () => {
    const { openCronMayRun, OPEN_CRON_INTERVAL_MS } = await import('../../src/server/services/jobs/cron-endpoint.js');
    const t = 1_000_000;
    expect(await openCronMayRun(t)).toBe(true);
    expect(await openCronMayRun(t + 1000)).toBe(false);
    expect(await openCronMayRun(t + OPEN_CRON_INTERVAL_MS - 1)).toBe(false);
    expect(await openCronMayRun(t + OPEN_CRON_INTERVAL_MS + 1)).toBe(true);
    delete process.env.CRON_SECRET;
    delete process.env.DATABASE_URL;
    delete process.env.MAYO_DEMO;
    const res = fakeResponse();
    await cronHandler({ headers: {} }, res);
    expect(res.statusCode).toBe(503); // not configured: the same plain answer for everyone, never a 401
  });
});

describe('setup code made at build time', () => {
  it('keeps only a hash, and the setup check accepts the code however it is typed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-setupcode-'));
    // @ts-expect-error plain JavaScript file outside the package
    const { writeSetupCode } = await import('../../../../scripts/vercel-setup-code.mjs');
    expect(writeSetupCode({ MAYO_SETUP_TOKEN: 'mine-mine-mine-mine' }, dir)).toBeNull(); // an own code wins: nothing written
    const code: string = writeSetupCode({}, dir);
    expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const hash = readFileSync(join(dir, 'setup-code.sha256'), 'utf8').trim();
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(code.replace(/-/g, ''));
    const { isValidSetupToken, setupTokenIsHashOnly } = await import('../../src/server/services/installer/setup-token.js');
    delete process.env.MAYO_SETUP_TOKEN;
    process.env.MAYO_SETUP_TOKEN_SHA256 = hash;
    try {
      expect(setupTokenIsHashOnly()).toBe(true);
      expect(isValidSetupToken(dir, code)).toBe(true);
      expect(isValidSetupToken(dir, code.toLowerCase().replace(/-/g, ' '))).toBe(true);
      expect(isValidSetupToken(dir, 'AAAA-AAAA-AAAA-AAAA')).toBe(false);
      expect(isValidSetupToken(dir, '')).toBe(false);
    } finally {
      delete process.env.MAYO_SETUP_TOKEN_SHA256;
    }
  });

  it('configure() takes the build hash, or falls back to a random code nobody knows', () => {
    const env: Record<string, string> = { DATABASE_URL: 'postgres://x' };
    configure(env);
    expect(env.MAYO_SETUP_TOKEN ?? env.MAYO_SETUP_TOKEN_SHA256).toBeTruthy();
    const own: Record<string, string> = { DATABASE_URL: 'postgres://x', MAYO_SETUP_TOKEN_SHA256: 'a'.repeat(64) };
    configure(own);
    expect(own.MAYO_SETUP_TOKEN).toBeUndefined();
  });
});

describe('added themes and plugins on a host with no disk (Vercel and Amplify)', () => {
  it('keeps them in the database only with a database and a long secret key', async () => {
    // @ts-expect-error plain JavaScript file outside the package
    const { applyPackagesStore } = await import('../../../../deploy/packages-store.mjs');
    const ok: Record<string, string> = { DATABASE_URL: 'postgres://x', MAYO_SECRET_KEY: 'k'.repeat(32) };
    applyPackagesStore(ok);
    expect(ok.MAYO_PACKAGES_STORE).toBe('db');
    expect(ok.MAYO_PACKAGES_READONLY).toBeUndefined();
    for (const env of [{ DATABASE_URL: 'postgres://x', MAYO_SECRET_KEY: 'short' }, { MAYO_SECRET_KEY: 'k'.repeat(32) }] as Record<string, string>[]) {
      applyPackagesStore(env);
      expect(env.MAYO_PACKAGES_STORE).toBeUndefined();
      expect(env.MAYO_PACKAGES_READONLY).toBe('1');
    }
  });
});
