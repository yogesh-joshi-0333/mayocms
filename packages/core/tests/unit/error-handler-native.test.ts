import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  globalErrorHandler,
  isNativeModuleMismatch,
  NATIVE_MODULE_MISMATCH_MESSAGE,
} from '../../src/server/middleware/error-handler.js';

describe('B13: native module mismatch gets an actionable error', () => {
  it('detects dlopen / NODE_MODULE_VERSION errors', () => {
    expect(isNativeModuleMismatch({ code: 'ERR_DLOPEN_FAILED' })).toBe(true);
    expect(isNativeModuleMismatch({ message: 'was compiled against NODE_MODULE_VERSION 115' })).toBe(true);
    expect(isNativeModuleMismatch({ code: 'ENOENT' })).toBe(false);
  });

  it('responds with NATIVE_MODULE_MISMATCH and the npm rebuild hint', () => {
    const logger = { error: vi.fn() } as never;
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })) } as unknown as Response;
    const err = Object.assign(new Error('dlopen failed'), { code: 'ERR_DLOPEN_FAILED' });
    globalErrorHandler(logger)(err, { method: 'POST', originalUrl: '/x' } as Request, res, () => {});
    expect(res.status).toHaveBeenCalledWith(500);
    const body = json.mock.calls[0]?.[0] as { error: { code: string; message: string } };
    expect(body.error.code).toBe('NATIVE_MODULE_MISMATCH');
    expect(body.error.message).toBe(NATIVE_MODULE_MISMATCH_MESSAGE);
    expect(body.error.message).toContain('npm rebuild');
  });
});
