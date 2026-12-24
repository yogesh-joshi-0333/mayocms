import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDbPath } from '../../src/server/config/paths.js';
import { sendError, sendOk } from '../../src/server/http/respond.js';

function fakeRes() {
  const res = { statusCode: 0, body: undefined as unknown, status: vi.fn(), json: vi.fn() };
  res.status.mockImplementation((c: number) => { res.statusCode = c; return res; });
  res.json.mockImplementation((b: unknown) => { res.body = b; return res; });
  return res;
}

describe('sendOk / sendError', () => {
  it('sendOk wraps data in the standard envelope (default 200)', () => {
    const res = fakeRes();
    sendOk(res as never, { a: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, data: { a: 1 }, meta: { version: '1.0.0' } });
  });

  it('sendOk accepts a custom status', () => {
    const res = fakeRes();
    sendOk(res as never, { id: 'x' }, 201);
    expect(res.statusCode).toBe(201);
  });

  it('sendError includes code, message, httpStatus and optional details', () => {
    const res = fakeRes();
    sendError(res as never, 400, 'VALIDATION_ERROR', 'bad', [{ path: 'a', message: 'm' }]);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'bad', httpStatus: 400, details: [{ path: 'a', message: 'm' }] },
    });
    const res2 = fakeRes();
    sendError(res2 as never, 404, 'NOT_FOUND', 'nope');
    expect((res2.body as { error: object }).error).not.toHaveProperty('details');
  });
});

describe('getDbPath', () => {
  const old = process.env.DATABASE_PATH;
  afterEach(() => {
    if (old === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = old;
  });

  it('uses DATABASE_PATH when set', () => {
    process.env.DATABASE_PATH = join('x', 'y.db');
    expect(getDbPath(join('site'))).toBe(join('x', 'y.db'));
  });

  it('falls back to <site>/data/mayo.db', () => {
    delete process.env.DATABASE_PATH;
    expect(getDbPath(join('site'))).toBe(join('site', 'data', 'mayo.db'));
  });
});
