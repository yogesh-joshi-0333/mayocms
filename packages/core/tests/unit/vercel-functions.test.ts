import { afterEach, describe, expect, it } from 'vitest';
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
    delete process.env.CRON_SECRET; // no secret configured: nobody gets in
    const res = fakeResponse();
    await cronHandler({ headers: { authorization: 'Bearer ' } }, res);
    expect(res.statusCode).toBe(401);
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
