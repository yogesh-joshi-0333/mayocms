import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript files outside the package
import { missingSettings } from '../../../../api/_boot.mjs';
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
    expect(missingSettings({})).toHaveLength(2);
    expect(missingSettings({ DATABASE_URL: 'postgres://x', MAYO_SETUP_TOKEN: 'secret' })).toEqual([]);
    expect(missingSettings({ MAYO_DEMO: '1', MAYO_SETUP_TOKEN: 'secret' })).toEqual([]); // demo: file database, still needs the code
    expect(missingSettings({ DATABASE_URL: 'postgres://x' }).join()).toContain('MAYO_SETUP_TOKEN');
  });

  it('shows a plain page, never a stack trace, while it is not configured', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.MAYO_SETUP_TOKEN;
    delete process.env.MAYO_DEMO;
    const res = fakeResponse();
    await indexHandler({ headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('DATABASE_URL');
    expect(res.body).toContain('MAYO_SETUP_TOKEN');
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
