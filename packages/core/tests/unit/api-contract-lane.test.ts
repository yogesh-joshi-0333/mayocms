import { describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { ListQueryError, parseListQuery } from '../../src/server/http/list-query.js';
import { parseBooleanFilter, parseFields, parseSort } from '../../src/server/http/list-contract.js';
import { decodeCursor, encodeCursor } from '../../src/server/http/cursor.js';
import { etagMatches, etagOf, ifMatchFailed } from '../../src/server/http/etag.js';
import { unsupportedWpRoute } from '../../src/server/routes/wp-compat.js';
import { mcpOriginAllowed } from '../../src/server/routes/mcp.js';

// Lane API (tasks 140/141/144): the shared list contract, ETag/If-Match,
// WP-compat matrix and MCP origin guard must fail closed on ambiguous or
// malformed input instead of silently ignoring it.

const fakeRes = () => {
  const sent: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: unknown) {
      sent.body = body;
      return res;
    },
  } as unknown as Response;
  return { res, sent };
};

describe('task 140: repeated list parameters are a 422, never silently merged or ignored', () => {
  const options = { sorts: ['name', 'createdAt'], defaultSort: 'name', fields: ['id', 'name'] };

  it('parseListQuery refuses array/object values for page, limit, sort, order and fields', () => {
    for (const query of [
      { page: ['1', '2'] },
      { limit: ['10', '20'] },
      { perPage: ['10', '20'] },
      { sort: ['name', 'createdAt'] },
      { order: ['asc', 'desc'] },
      { fields: ['name', 'id'] },
      { sort: { name: '1' } },
    ]) {
      let err: unknown;
      try {
        parseListQuery(query as Record<string, unknown>, options);
      } catch (e) {
        err = e;
      }
      expect(err, JSON.stringify(query)).toBeInstanceOf(ListQueryError);
      expect((err as ListQueryError).details[0]?.path).toBe(Object.keys(query)[0]);
    }
  });

  it('parseListQuery still accepts plain string and number scalars', () => {
    expect(parseListQuery({ page: '2', limit: 10, sort: '-createdAt', fields: 'name' }, options)).toMatchObject({
      page: 2,
      limit: 10,
      sort: 'createdAt',
      order: 'desc',
      fields: ['id', 'name'],
    });
  });

  it('list-contract parsers refuse a repeated parameter instead of ignoring it', () => {
    const a = fakeRes();
    expect(parseFields(a.res, ['name', 'id'], ['id', 'name'])).toBeNull();
    expect(a.sent.status).toBe(422);

    const b = fakeRes();
    expect(parseSort(b.res, ['name', '-name'], ['name'])).toBeNull();
    expect(b.sent.status).toBe(422);

    const c = fakeRes();
    expect(parseBooleanFilter(c.res, ['true', 'false'], 'active')).toBeNull();
    expect(c.sent.status).toBe(422);
  });

  it('a cursor must be exactly the canonical encoding this server issues', () => {
    const good = encodeCursor(['2027-01-01T00:00:00.000Z', 'abc']);
    expect(decodeCursor(good, 2)).toEqual(['2027-01-01T00:00:00.000Z', 'abc']);
    // Buffer's base64url decoder ignores junk characters and padding; a cursor
    // carrying them was not issued here and must not position a read.
    expect(decodeCursor(`!!${good}!!`, 2)).toBeNull();
    expect(decodeCursor(`${good}=`, 2)).toBeNull();
    expect(decodeCursor(` ${good} `, 2)).toBeNull();
  });
});

describe('task 141: If-Match uses strong comparison', () => {
  const current = { id: '1', title: 'Hello' };
  const reqWith = (header: string) =>
    ({ header: (name: string) => (name === 'if-match' ? header : undefined) }) as unknown as Request;

  it('a weak tag never satisfies If-Match, but still revalidates If-None-Match', () => {
    const etag = etagOf(current);
    expect(ifMatchFailed(reqWith(`W/${etag}`), current)).toBe(true);
    expect(ifMatchFailed(reqWith(etag), current)).toBe(false);
    expect(ifMatchFailed(reqWith('*'), current)).toBe(false);
    expect(etagMatches(`W/${etag}`, etag)).toBe(true);
  });
});

describe('task 144: WP-compat matrix and MCP origin fail closed', () => {
  it('a method Mayo does not offer on a supported WP path falls through to the 405 handler', () => {
    // Known address + wrong method is 405 rest_no_route with an Allow header
    // (docs/extension-api.md), answered after this check; only a known but
    // unsupported WordPress route is the 501 shape.
    expect(unsupportedWpRoute('DELETE', '/wp-json/wp/v2/posts')).toBeNull();
    expect(unsupportedWpRoute('POST', '/wp-json/wp/v2/types')).toBeNull();
    expect(unsupportedWpRoute('PUT', '/wp-json/wp/v2/users/me')).toBeNull();
    expect(unsupportedWpRoute('POST', '/wp-json/wp/v2/users')?.path).toBe('/wp-json/wp/v2/users');
    // Supported combinations and unknown addresses stay untouched.
    expect(unsupportedWpRoute('GET', '/wp-json/wp/v2/posts')).toBeNull();
    expect(unsupportedWpRoute('DELETE', '/wp-json/wp/v2/posts/12')).toBeNull();
    expect(unsupportedWpRoute('GET', '/wp-json/wp/v2/nope')).toBeNull();
    expect(unsupportedWpRoute('HEAD', '/wp-json/wp/v2/posts')).toBeNull();
    expect(unsupportedWpRoute('OPTIONS', '/wp-json/wp/v2/posts')).toBeNull();
  });

  it('the MCP origin guard only accepts a bare http(s) origin for this host', () => {
    const reqWith = (origin: string | undefined, host = 'site.example') =>
      ({ headers: { origin, host } }) as unknown as Request;
    expect(mcpOriginAllowed(reqWith(undefined))).toBe(true);
    expect(mcpOriginAllowed(reqWith('https://site.example'))).toBe(true);
    expect(mcpOriginAllowed(reqWith('https://evil.example'))).toBe(false);
    // A browser Origin is scheme://host[:port] and nothing else; anything
    // carrying credentials, a path or another scheme is crafted, not a browser.
    expect(mcpOriginAllowed(reqWith('https://user:pass@site.example'))).toBe(false);
    expect(mcpOriginAllowed(reqWith('https://site.example/some/path'))).toBe(false);
    expect(mcpOriginAllowed(reqWith('https://site.example/?x=1'))).toBe(false);
    expect(mcpOriginAllowed(reqWith('ftp://site.example'))).toBe(false);
    expect(mcpOriginAllowed(reqWith('null'))).toBe(false);
  });
});
