/**
 * Scan B16: a client mistake (bad JSON, a body over the limit, a file over the
 * upload limit) must get a 4xx with a clear code, not "internal server error",
 * and must not be written to the error log.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import multer from 'multer';
import { globalErrorHandler } from '../../src/server/middleware/error-handler.js';
import { API_VERSION } from '../../src/server/http/api-version.js';

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 } });
  app.post('/json', (_req, res) => {
    res.json({ ok: true });
  });
  app.post('/upload', upload.single('file'), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(globalErrorHandler(logger as never));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function call(path: string, init: RequestInit): Promise<{ status: number; body: { error: { code: string; message: string; httpStatus: number } } }> {
  logger.error.mockClear();
  const res = await fetch(base + path, { method: 'POST', ...init });
  return { status: res.status, body: (await res.json()) as never };
}

describe('B16: client errors are 4xx, not 500', () => {
  it('bad JSON -> 400 INVALID_JSON, not logged as an error', async () => {
    const r = await call('/json', { headers: { 'content-type': 'application/json' }, body: '{"a":' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_JSON');
    expect(r.body.error.httpStatus).toBe(400);
    expect(r.body.error.message).not.toMatch(/internal server error/i);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('JSON body over the limit -> 413 PAYLOAD_TOO_LARGE', async () => {
    const r = await call('/json', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ a: 'x'.repeat(5000) }),
    });
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('upload over the file limit -> 413 FILE_TOO_LARGE', async () => {
    const form = new FormData();
    form.append('file', new Blob(['0123456789abcdef']), 'big.txt');
    const r = await call('/upload', { body: form });
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe('FILE_TOO_LARGE');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('unexpected upload field -> 400 INVALID_UPLOAD', async () => {
    const form = new FormData();
    form.append('other', new Blob(['x']), 'a.txt');
    const r = await call('/upload', { body: form });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVALID_UPLOAD');
  });

  it('a real server error is still a logged 500 with the generic message', async () => {
    const app = express();
    app.get('/boom', () => {
      throw new Error('db exploded');
    });
    app.use(globalErrorHandler(logger as never));
    const s = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => s.once('listening', () => r()));
    logger.error.mockClear();
    const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/boom`);
    const body = (await res.json()) as { error: { code: string; message: string }; meta: { version: string } };
    await new Promise<void>((r) => s.close(() => r()));
    expect(res.status).toBe(500);
    // Same API version as every other error answer, not the package version.
    expect(body.meta.version).toBe(API_VERSION);
    expect(body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(body.error.message).not.toContain('db exploded');
    expect(logger.error).toHaveBeenCalled();
  });
});
