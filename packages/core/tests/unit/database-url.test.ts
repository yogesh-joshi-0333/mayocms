import { describe, expect, it } from 'vitest';
import { applyDatabaseUrlAlias, DATABASE_URL_NAMES, explainDatabaseError, findDatabaseUrl, hostKeepsNoFiles, knownDatabaseError } from '../../src/server/db/database-url.js';
import { DATABASE_URL_NAMES as BOOT_NAMES, configure, missingSettings } from '../../../../api/_boot.mjs';

describe('database address names (HO12)', () => {
  it('DATABASE_URL wins, then POSTGRES_URL, then MYSQL_URL', () => {
    expect(findDatabaseUrl({ DATABASE_URL: 'a', POSTGRES_URL: 'b', MYSQL_URL: 'c' })).toEqual({ name: 'DATABASE_URL', value: 'a' });
    expect(findDatabaseUrl({ POSTGRES_URL: 'b', MYSQL_URL: 'c' })?.name).toBe('POSTGRES_URL');
    expect(findDatabaseUrl({ MYSQL_URL: 'c' })?.name).toBe('MYSQL_URL');
    expect(findDatabaseUrl({ DATABASE_URL: '  ', POSTGRES_URL: 'b' })?.name).toBe('POSTGRES_URL');
    expect(findDatabaseUrl({})).toBeNull();
  });
  it('copies into DATABASE_URL and says only the name', () => {
    const env: Record<string, string | undefined> = { POSTGRES_URL: 'postgres://u:p@h/db' };
    expect(applyDatabaseUrlAlias(env)).toBe('POSTGRES_URL');
    expect(env.DATABASE_URL).toBe('postgres://u:p@h/db');
    expect(applyDatabaseUrlAlias(env)).toBeNull();
  });
  it('the Vercel boot uses the same names', () => {
    expect([...BOOT_NAMES]).toEqual([...DATABASE_URL_NAMES]);
    const env: Record<string, string | undefined> = { MYSQL_URL: 'mysql://u:p@h/db' };
    expect(missingSettings(env)).toEqual([]);
    configure(env);
    expect(env.DATABASE_URL).toBe('mysql://u:p@h/db');
    expect(env.DATABASE_CLIENT).toBe('mysql');
    expect(missingSettings({})).toHaveLength(1);
  });
  it('each failure has its own plain text and never repeats the address', () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ code: '28P01', message: 'password authentication failed for user "u"' }, /user name or password/],
      [{ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND db.example' }, /host name is not known/],
      [{ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:5432' }, /Nothing answered/],
      [new Error('Connection terminated due to connection timeout'), /asleep/],
      [new Error('no pg_hba.conf entry for host, SSL off'), /secure connection/],
      [{ code: '42501', message: 'permission denied for schema public' }, /create tables/],
      [{ code: '3D000', message: 'database "x" does not exist' }, /does not exist/],
      [new Error('something odd postgres://u:secret@h/db'), /Check the connection string/],
    ];
    const seen = new Set<string>();
    for (const [err, re] of cases) {
      const text = explainDatabaseError(err);
      expect(text).toMatch(re);
      expect(text).not.toContain('secret');
      seen.add(text);
    }
    expect(seen.size).toBe(cases.length);
  });
  it('finds the reason inside a failed query and in a list of tried addresses', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    expect(explainDatabaseError(Object.assign(new Error('Failed query'), { cause: refused }))).toMatch(/Nothing answered/);
    expect(explainDatabaseError(new AggregateError([refused], ''))).toMatch(/Nothing answered/);
    expect(explainDatabaseError(new Error('Connection terminated unexpectedly'))).toMatch(/closed the connection/);
    expect(knownDatabaseError(new Error('UNIQUE constraint failed'))).toBeNull();
  });
  it('knows hosts without a lasting disk', () => {
    expect(hostKeepsNoFiles({ VERCEL: '1' })).toBe(true);
    expect(hostKeepsNoFiles({ AWS_LAMBDA_FUNCTION_NAME: 'x' })).toBe(true);
    expect(hostKeepsNoFiles({})).toBe(false);
  });
});
