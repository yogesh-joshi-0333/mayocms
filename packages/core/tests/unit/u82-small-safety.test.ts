/**
 * U82: an error after the answer started, and links that look inside but are not.
 */
import { describe, it, expect, vi } from 'vitest';
import { globalErrorHandler } from '../../src/server/middleware/error-handler.js';
import { sanitizeHref } from '../../src/server/services/content/tiptap-html.js';
import { sanitizeAllowedHref } from '../../src/server/services/content/html-sanitizer.js';

describe('error handler after the answer started', () => {
  it('logs, hands the error to Express and writes nothing', () => {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    const res = { headersSent: true, status: vi.fn(), json: vi.fn() };
    const next = vi.fn();
    const err = new Error('late failure');
    globalErrorHandler(logger as never)(err as never, { method: 'GET', originalUrl: '/x' } as never, res as never, next);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(err);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('links that point to another site', () => {
  it('sanitizeHref keeps one slash and refuses // and /\\', () => {
    expect(sanitizeHref('/about')).toBe('/about');
    expect(sanitizeHref('//evil.example/x')).toBe('#');
    expect(sanitizeHref('/\\evil.example/x')).toBe('#');
  });
  it('sanitizeAllowedHref refuses // and /\\', () => {
    expect(sanitizeAllowedHref('/about')).toBe('/about');
    expect(sanitizeAllowedHref('//evil.example/x')).toBeNull();
    expect(sanitizeAllowedHref('/\\evil.example/x')).toBeNull();
  });
});
