import { describe, expect, it } from 'vitest';
import {
  importRedirectsCsv,
  MAX_REGEX_MATCH_PATH_LENGTH,
  MAX_REGEX_REDIRECTS,
  RedirectError,
  substituteRegexTarget,
  validateRegexPattern,
  validateRegexTarget,
} from '../../src/server/services/content/redirect-service.js';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { redirects } from '../../src/server/db/schema.js';

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof RedirectError) return err.code;
    throw err;
  }
  return 'NO_ERROR';
};

describe('regex redirects: pattern limits (task 118)', () => {
  it('accepts an anchored pattern with capture groups', () => {
    const { pattern, groupCount, regex } = validateRegexPattern('^/old/(\\d+)-([a-z-]+)$');
    expect(pattern).toBe('^/old/(\\d+)-([a-z-]+)$');
    expect(groupCount).toBe(2);
    expect(regex.test('/old/42-hello-world')).toBe(true);
    expect(regex.test('/old/hello')).toBe(false);
  });

  it('requires both anchors and a leading slash', () => {
    expect(code(() => validateRegexPattern('/old/(.*)'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^old/(.*)$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/old/(.*)'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/old/($'))).toBe('INVALID_REGEX_PATTERN');
  });

  it('refuses reserved prefixes, backreferences and lookarounds', () => {
    expect(code(() => validateRegexPattern('^/admin/(.*)$'))).toBe('RESERVED_FROM_PATH');
    expect(code(() => validateRegexPattern('^/api/(.*)$'))).toBe('RESERVED_FROM_PATH');
    expect(code(() => validateRegexPattern('^/(a+)\\1$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/old/(?=x)(.*)$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/old/(?<=x)(.*)$'))).toBe('INVALID_REGEX_PATTERN');
  });

  it('refuses nested or ambiguous quantifiers that can stall the server (ReDoS)', () => {
    expect(code(() => validateRegexPattern('^/(a+)+$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(.*)*$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/([a-z]+)*$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(a|aa)+$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/a**$'))).toBe('INVALID_REGEX_PATTERN');
    // A quantified group with no quantifier or choice inside is fine.
    expect(validateRegexPattern('^/(ab)+$').groupCount).toBe(1);
    expect(validateRegexPattern('^/old/(.*)$').groupCount).toBe(1);
  });

  it('refuses more than two sequential variable-length quantifiers (they multiply backtracking)', () => {
    // Each extra `(.*)-` segment multiplies the ways a failing path can be
    // split between segments; five of them stall on a 200-character path.
    expect(code(() => validateRegexPattern('^/(.*)-(.*)-(.*)!$'))).toBe('INVALID_REGEX_PATTERN');
    // An empty class (`[]`, `[^]`) is complete in JavaScript; it must not
    // swallow the rest of the pattern past the scanner.
    expect(code(() => validateRegexPattern('^/[](a+)+$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/[^](a+)+$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/[](.*)-(.*)-(.*)!$'))).toBe('INVALID_REGEX_PATTERN');
    expect(validateRegexPattern('^/[^](a)$').groupCount).toBe(1);
    expect(validateRegexPattern('^/[]](a)$').groupCount).toBe(1);
    expect(validateRegexPattern('^/[\\]](a)$').groupCount).toBe(1);
    expect(code(() => validateRegexPattern('^/(.*)-(.*)-(.*)-(.*)-(.*)!$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/([a-z]+)-([0-9]+)-(.+)$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(.{1,})-(.{0,})-(.*)$'))).toBe('INVALID_REGEX_PATTERN');
    // A large bounded repeat behaves the same way, so it counts too.
    expect(code(() => validateRegexPattern('^/(.{0,64})-(.{0,64})-(.{0,64})$'))).toBe('INVALID_REGEX_PATTERN');
    // Two variable-length quantifiers, exact repeats and one variable-length
    // quantifier per alternation branch stay allowed.
    expect(validateRegexPattern('^/(\\d+)-([a-z-]+)$').groupCount).toBe(2);
    expect(validateRegexPattern('^/(\\d{4})/(\\d{2})/(.*)$').groupCount).toBe(3);
    expect(validateRegexPattern('^/(?:old/(.*)|older/(.*))$').groupCount).toBe(2);
    expect(code(() => validateRegexPattern('^/(?:a/(.*)-(.*)|b/(.*)-(.*)-(.*))$'))).toBe('INVALID_REGEX_PATTERN');
  });

  it('counts every variable-length quantifier towards the sequential cap', () => {
    // Bounded repeats at or below the old 32 threshold stall the same way
    // when enough of them sit in sequence: this pattern took ~40s on a
    // 200-character failing path while only its two `(.*)` were counted.
    expect(code(() => validateRegexPattern('^/(.*)(.{0,32})(.{0,32})(.{0,32})(.{0,32})(.*)!$')))
      .toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(.{0,32})-(.{0,32})-(.{0,32})$'))).toBe('INVALID_REGEX_PATTERN');
    // Any range counts, however small, as does `?`: enough small repeats in
    // sequence multiply the splits just like unbounded ones.
    expect(code(() => validateRegexPattern('^/(.{0,1})-(.{1,2})-(.{2,3})$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern(`^/${'(?:.{0,2})'.repeat(20)}!$`))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/a?b?c?$'))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(?:a/(.{0,32})|b/(.{0,32})-(.{0,32})-(.{0,32}))$')))
      .toBe('INVALID_REGEX_PATTERN');
    // Two variable-length quantifiers stay allowed, lazy markers are not a
    // second quantifier, and one or two per alternation branch is fine.
    expect(validateRegexPattern('^/(.*)(.{0,32})!$').groupCount).toBe(2);
    expect(validateRegexPattern('^/(.{0,32}?)(.{1,32}?)$').groupCount).toBe(2);
    expect(validateRegexPattern('^/old/?(.*)$').groupCount).toBe(1);
    expect(validateRegexPattern('^/(?:a/(.{0,32})-(.{0,32})|b/(.{0,32}))$').groupCount).toBe(3);
    // Exact repeats (`{4}`, `{32}`) cannot change length, so they do not count.
    expect(validateRegexPattern('^/(\\d{4})/(\\d{2})/(\\d{2})/(.*)$').groupCount).toBe(4);
    expect(validateRegexPattern('^/(.{32})(.{32})(.*)$').groupCount).toBe(3);
  });

  it('refuses the bounded-repeat stall pattern quickly and runs the worst allowed one fast', () => {
    // Refusal must happen at validation time, without ever running the
    // pattern against a path (running it is the ~40s stall).
    let started = Date.now();
    expect(code(() => validateRegexPattern('^/(.*)(.{0,32})(.{0,32})(.{0,32})(.{0,32})(.*)!$')))
      .toBe('INVALID_REGEX_PATTERN');
    expect(Date.now() - started).toBeLessThan(1000);
    // The heaviest bounded pattern still allowed answers a maximum-length
    // failing path quickly.
    const { regex } = validateRegexPattern('^/(.*)(.{0,32})!$');
    const path = `/${'a'.repeat(MAX_REGEX_MATCH_PATH_LENGTH - 1)}`;
    expect(path.length).toBe(MAX_REGEX_MATCH_PATH_LENGTH);
    started = Date.now();
    expect(regex.test(path)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('caps choices, so repeated ambiguous groups cannot stall either', () => {
    expect(code(() => validateRegexPattern(`^/${'(?:a|aa)'.repeat(13)}$`))).toBe('INVALID_REGEX_PATTERN');
    expect(validateRegexPattern('^/(en|fr|de|es|it|pt|nl|ja|ko|zh|ar|hi)/(.*)$').groupCount).toBe(2);
  });

  it('the worst allowed pattern answers a long failing path quickly', () => {
    const { regex } = validateRegexPattern('^/(.*)-(.*)!$');
    const path = `/${Array(40).fill('aaaa').join('-')}`;
    expect(path.length).toBe(MAX_REGEX_MATCH_PATH_LENGTH);
    const started = Date.now();
    expect(regex.test(path)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('caps pattern length and group count', () => {
    expect(code(() => validateRegexPattern(`^/${'a'.repeat(250)}$`))).toBe('INVALID_REGEX_PATTERN');
    expect(code(() => validateRegexPattern('^/(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)$'))).toBe('INVALID_REGEX_PATTERN');
  });
});

describe('regex redirects: target template (task 118)', () => {
  it('accepts $1..$9 placeholders for groups that exist', () => {
    expect(validateRegexTarget('/new/$2/$1', 2)).toBe('/new/$2/$1');
    expect(validateRegexTarget('https://example.com/new/$1', 1)).toBe('https://example.com/new/$1');
    expect(validateRegexTarget('/plain', 1)).toBe('/plain');
  });

  it('refuses placeholders that could choose the host or do not exist', () => {
    expect(code(() => validateRegexTarget('$1', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('/$1', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('https://$1.example.com/x', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('/new/$2', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('/new/$0', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('/new/$$1', 1))).toBe('INVALID_TO_URL');
    expect(code(() => validateRegexTarget('javascript:alert($1)', 1))).toBe('INVALID_TO_URL');
  });

  it('substitutes captures encoded, so a capture cannot inject a query, fragment or host', () => {
    expect(substituteRegexTarget('/new/$1', ['hello-world'])).toBe('/new/hello-world');
    expect(substituteRegexTarget('/new/$1', ['a/b'])).toBe('/new/a/b');
    expect(substituteRegexTarget('/new/$1', ['x?admin=1#y'])).toBe('/new/x%3Fadmin%3D1%23y');
    expect(substituteRegexTarget('/new/$1', ['..\\evil'])).toBe('/new/..%5Cevil');
    expect(substituteRegexTarget('/new/$1', [undefined])).toBe('/new/');
  });
});

describe('regex redirects: CSV dry run (task 118)', () => {
  it('counts regex rules already stored against the limit, like the real import does', async () => {
    const conn = createDatabase(':memory:');
    try {
      runMigrations(conn.db);
      // One slot left: a file with two regex rules can only create the first.
      for (let i = 0; i < MAX_REGEX_REDIRECTS - 1; i++) {
        conn.db
          .insert(redirects)
          .values({ id: `seed-${i}`, fromPath: `^/seed-${i}/(.*)$`, toUrl: '/seeded/$1', statusCode: 301, isRegex: true })
          .run();
      }
      const csv = 'from,to,status,regex\n^/dry-one/(.*)$,/one/$1,301,true\n^/dry-two/(.*)$,/two/$1,301,true\n';
      const dry = await importRedirectsCsv(conn.db, csv, true);
      expect(dry.created).toBe(1);
      expect(dry.errors.map((e) => e.code)).toEqual(['REGEX_LIMIT']);
      // The dry run wrote nothing.
      expect(conn.db.select().from(redirects).all()).toHaveLength(MAX_REGEX_REDIRECTS - 1);
    } finally {
      conn.close();
    }
  });
});
