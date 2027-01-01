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
  app.get('/refused', () => {
    throw Object.assign(new Error('Not found.'), { httpStatus: 404, code: 'NOT_FOUND' });
  });
  app.get('/trouble/:code', (req) => {
    if (req.params.code === 'DATABASE') {
      throw new Error('Failed query: select 1', { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }) });
    }
    throw Object.assign(new Error('failed at /srv/site/uploads'), { code: req.params.code });
  });
  app.get('/posts/:slug', (_req, res) => {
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
  it('a refusal by the code itself (404, 409) is a warning in the log, a real fault an error', async () => {
    expect((await call('/refused', { method: 'GET' })).status).toBe(404);
    expect(logger.error).not.toHaveBeenCalled();
    await call('/trouble/OTHER', { method: 'GET' });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('says trouble on the server in plain words, without the path, and keeps other errors closed', async () => {
    const words = async (code: string) => (await call(`/trouble/${code}`, { method: 'GET' })).body.error;
    expect(await words('SQLITE_BUSY')).toMatchObject({ code: 'DATABASE_BUSY', httpStatus: 503 });
    expect(await words('ENOSPC')).toMatchObject({ code: 'DISK_FULL', httpStatus: 507 });
    const folder = await words('EACCES');
    expect(folder.message).toMatch(/permissions of the site folder/);
    expect(folder.message).not.toContain('/srv');
    expect(await words('DATABASE')).toMatchObject({ code: 'DATABASE_UNAVAILABLE', httpStatus: 503 });
    expect((await words('OTHER')).message).toMatch(/^An internal server error/);
  });

  it('a broken % code in an address is a 400 in plain words: a page for a person, JSON for a program', async () => {
    const json = await call('/posts/%E0%A4%A', { method: 'GET' });
    expect(json.status).toBe(400);
    expect(json.body.error.code).toBe('BAD_ADDRESS');
    const page = await fetch(`${base}/posts/%E0%A4%A`, { headers: { accept: 'text/html' } });
    expect(page.status).toBe(400);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('broken % code');
    expect(logger.error).not.toHaveBeenCalled();
  });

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
