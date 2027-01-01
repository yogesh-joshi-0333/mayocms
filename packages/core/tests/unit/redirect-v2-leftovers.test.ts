import { describe, expect, it, afterEach } from 'vitest';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { redirects } from '../../src/server/db/schema.js';
import {
  createRedirect,
  exportRedirectsCsv,
  importRedirectsCsv,
  listNotFound,
  matchAndRecordRedirect,
  recordNotFound,
  redirectOnSlugChange,
  resetNotFoundBuffer,
  validateRegexPattern,
} from '../../src/server/services/content/redirect-service.js';

let conn: DatabaseConnection | undefined;
afterEach(() => {
  resetNotFoundBuffer();
  conn?.close();
  conn = undefined;
});
const setup = () => {
  conn = createDatabase(':memory:');
  runMigrations(conn.db);
  return conn.db;
};
const seed = (
  db: ReturnType<typeof setup>,
  row: { fromPath: string; toUrl: string; statusCode?: number; isRegex?: boolean; createdAt?: string }
) => {
  db.insert(redirects)
    .values({
      id: `seed-${row.fromPath}`,
      fromPath: row.fromPath,
      toUrl: row.toUrl,
      statusCode: row.statusCode ?? 301,
      isRegex: row.isRegex ?? false,
      hits: 0,
      createdAt: row.createdAt ?? '2026-01-01T00:00:00.000Z',
    })
    .run();
};
const seedChain = (db: ReturnType<typeof setup>, length: number) => {
  for (let i = 0; i < length; i++) {
    seed(db, { fromPath: `/chain-${i}`, toUrl: i + 1 < length ? `/chain-${i + 1}` : '/chain-end' });
  }
};

describe('redirect v2 leftovers (task 118)', () => {
  it('refuses a loop that closes only after a long chain', async () => {
    const db = setup();
    seedChain(db, 30);
    await expect(createRedirect(db, { fromPath: '/chain-end', toUrl: '/chain-0', statusCode: 301 }))
      .rejects.toMatchObject({ code: 'REDIRECT_LOOP' });
  });

  it('flattens a target through a long chain in one hop', async () => {
    const db = setup();
    seedChain(db, 30);
    const created = await createRedirect(db, { fromPath: '/start', toUrl: '/chain-0', statusCode: 301 });
    expect(created.toUrl).toBe('/chain-end');
  });

  it('does not auto-redirect a slug change into a regex loop', async () => {
    const db = setup();
    seed(db, { fromPath: '^/post/new$', toUrl: '/post/old', isRegex: true });
    const made = await redirectOnSlugChange(db, {
      postTypeSlug: 'post', oldSlug: 'old', newSlug: 'new', wasPublic: true,
    });
    expect(made).toBe(false);
    expect(db.select().from(redirects).all().some((r) => r.fromPath === '/post/old')).toBe(false);
  });

  it('moves inbound redirects that point at the old slug with a slash and query', async () => {
    const db = setup();
    seed(db, { fromPath: '/inbound', toUrl: '/post/old/?utm=1' });
    const made = await redirectOnSlugChange(db, {
      postTypeSlug: 'post', oldSlug: 'old', newSlug: 'new', wasPublic: true,
    });
    expect(made).toBe(true);
    const inbound = db.select().from(redirects).all().find((r) => r.fromPath === '/inbound');
    expect(inbound?.toUrl).toBe('/post/new?utm=1');
  });

  it('exports CSV oldest first so regex priority survives a round trip', async () => {
    const db = setup();
    seed(db, { fromPath: '^/first/(.*)$', toUrl: '/a/$1', isRegex: true, createdAt: '2026-01-01T00:00:00.000Z' });
    seed(db, { fromPath: '^/second/(.*)$', toUrl: '/b/$1', isRegex: true, createdAt: '2026-01-02T00:00:00.000Z' });
    const csv = await exportRedirectsCsv(db);
    expect(csv.indexOf('^/first/')).toBeLessThan(csv.indexOf('^/second/'));
  });

  it('keeps a newly created regex rule behind older regex rules', async () => {
    const db = setup();
    // An older rule whose stored time is ahead of this clock (import, clock
    // skew) must still win: priority is creation order, not wall time.
    seed(db, {
      fromPath: '^/prio/(.*)$', toUrl: '/first/$1', isRegex: true,
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await createRedirect(db, { fromPath: '^/prio/(.+)$', toUrl: '/second/$1', statusCode: 301, isRegex: true });
    expect(await matchAndRecordRedirect(db, '/prio/page')).toMatchObject({ toUrl: '/first/page' });
  });

  it('takes 404 log lines a regex rule now covers off the missing list', async () => {
    const db = setup();
    await recordNotFound(db, '/covered/page');
    await recordNotFound(db, '/still-missing');
    await createRedirect(db, { fromPath: '^/covered/(.*)$', toUrl: '/new/$1', statusCode: 301, isRegex: true });
    const items = await listNotFound(db);
    expect(items.some((i) => i.path === '/covered/page')).toBe(false);
    expect(items.some((i) => i.path === '/still-missing')).toBe(true);
  });

  it('refuses regex group syntax it cannot count safely', () => {
    for (const pattern of ['^/old/(?i)(.*)$', '^/old/(?i:abc)$', '^/old/(?<name>.*)$', "^/old/(?'name'.*)$"]) {
      expect(() => validateRegexPattern(pattern), pattern).toThrowError(
        expect.objectContaining({ code: 'INVALID_REGEX_PATTERN' })
      );
    }
    // An escaped parenthesis followed by ? is an ordinary optional literal.
    expect(validateRegexPattern('^/old/\\(?x\\)$').groupCount).toBe(0);
  });

  it('imports CSV with API field names as the header', async () => {
    const db = setup();
    const csv = 'fromPath,toUrl,statusCode,isRegex\n/alias-a,/alias-b,302,false\n';
    const report = await importRedirectsCsv(db, csv, false);
    expect(report).toMatchObject({ created: 1, errors: [] });
    expect(await matchAndRecordRedirect(db, '/alias-a')).toMatchObject({ toUrl: '/alias-b', statusCode: 302 });
  });

  it('refuses a CSV file with an unterminated quoted cell', async () => {
    const db = setup();
    await expect(importRedirectsCsv(db, 'from,to,status\n"/broken,/x,301\n', true))
      .rejects.toMatchObject({ code: 'INVALID_CSV' });
  });

  it('keeps a quote inside an unquoted CSV cell as a literal', async () => {
    const db = setup();
    const report = await importRedirectsCsv(db, 'from,to,status\n/say"hi,/x,301\n', false);
    expect(report).toMatchObject({ created: 1, errors: [] });
  });
});
