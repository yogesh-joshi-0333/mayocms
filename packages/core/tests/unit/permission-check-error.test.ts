import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/server/db/client.js', async (original) => ({
  ...(await original<object>()),
  getDatabase: () => {
    throw new Error('database gone');
  },
}));

const { requireAnyPermission, requirePermission } = await import('../../src/server/middleware/auth.js');

describe('permission checks when the sign-in lookup fails', () => {
  it.each([
    ['requirePermission', requirePermission('posts:create')],
    ['requireAnyPermission', requireAnyPermission(['posts:create', 'posts:publish'])],
  ])('%s hands the error on, so the request gets an answer', async (_name, guard) => {
    const req = { method: 'POST', headers: { authorization: 'Basic dTpw' }, cookies: {} } as unknown as Request;
    const error = await new Promise((resolve) => guard(req, {} as Response, resolve as NextFunction));
    expect(error).toMatchObject({ message: 'database gone' });
  }, 3000);
});
