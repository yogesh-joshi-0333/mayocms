import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { compressionMiddleware } from '../../src/server/middleware/compression.js';

// Weak-spots quick win G2: built-in compression (node:zlib, no extra package) for text responses.
describe('response compression', () => {
  let server: Server;
  let url: string;
  const big = JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, title: `A fairly ordinary title number ${i}` })) });
  const html = '<!doctype html><title>x</title>' + '<p>hello hello hello</p>'.repeat(300);

  beforeAll(async () => {
    const app = express();
    app.use(compressionMiddleware());
    app.get('/json', (_q, r) => void r.type('application/json').send(big));
    app.get('/html', (_q, r) => void r.type('html').send(html));
    // A large body piped in (as static files are) must not stall when the compressor's buffer fills.
    app.get('/large-piped', (_q, r) => {
      r.type('application/javascript');
      Readable.from(Array.from({ length: 4000 }, (_, i) => Buffer.from(`function f${i}(){return ${i}*${i};}\n`.repeat(10)))).pipe(r);
    });
    app.get('/small', (_q, r) => void r.type('application/json').send('{"ok":true}'));
    app.get('/image', (_q, r) => void r.type('image/png').send(Buffer.alloc(5000, 1)));
    app.get('/encoded', (_q, r) => void r.set('Content-Encoding', 'identity').type('application/json').send(big));
    app.get('/no-transform', (_q, r) => void r.set('Cache-Control', 'no-transform').type('application/json').send(big));
    // Some handlers (Astro's page handler) put every header inside writeHead().
    app.get('/write-head', (_q, r) => {
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Custom': 'kept' });
      r.write(html.slice(0, 5000));
      r.end(html.slice(5000));
    });
    // Live-reload and other event streams must reach the browser at once, never held back in a compressor.
    app.get('/events', (_q, r) => {
      r.type('text/event-stream');
      r.write(`event: reload\ndata: ${'x'.repeat(2000)}\n\n`);
      r.end();
    });
    app.get('/stream', (_q, r) => {
      r.type('text/plain');
      for (let i = 0; i < 200; i++) r.write(`line ${i} of a streamed answer\n`);
      r.end('done\n');
    });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());

  // fetch() would decode the answer for us; the raw client shows what is really sent.
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    new Promise<{ res: { headers: { get: (name: string) => string | null } }; body: Buffer }>((resolve, reject) => {
      const req = request(`${url}${path}`, { method, headers: { 'Accept-Encoding': 'identity', ...headers } }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (c: Buffer) => chunks.push(c));
        incoming.on('end', () =>
          resolve({ res: { headers: { get: (name: string) => (incoming.headers[name.toLowerCase()] as string | undefined) ?? null } }, body: Buffer.concat(chunks) }),
        );
      });
      req.on('error', reject);
      req.end();
    });

  it('compresses JSON and HTML with brotli when offered, and the body decodes to the original', async () => {
    const json = await get('/json', { 'Accept-Encoding': 'br, gzip' });
    expect(json.res.headers.get('content-encoding')).toBe('br');
    expect(json.res.headers.get('vary')).toMatch(/accept-encoding/i);
    expect(json.res.headers.get('content-length')).toBeNull();
    expect(brotliDecompressSync(json.body).toString()).toBe(big);
    expect(json.body.length).toBeLessThan(big.length / 3);
    const page = await get('/html', { 'Accept-Encoding': 'gzip' });
    expect(page.res.headers.get('content-encoding')).toBe('gzip');
    expect(gunzipSync(page.body).toString()).toBe(html);
  });

  it('leaves answers alone when it should', async () => {
    expect((await get('/json')).res.headers.get('content-encoding')).toBeNull(); // not asked for
    expect((await get('/json', { 'Accept-Encoding': 'gzip;q=0, br;q=0' })).res.headers.get('content-encoding')).toBeNull();
    expect((await get('/small', { 'Accept-Encoding': 'gzip' })).res.headers.get('content-encoding')).toBeNull(); // too small to matter
    expect((await get('/image', { 'Accept-Encoding': 'gzip' })).res.headers.get('content-encoding')).toBeNull(); // already compressed
    expect((await get('/encoded', { 'Accept-Encoding': 'gzip' })).res.headers.get('content-encoding')).toBe('identity'); // never twice
    expect((await get('/no-transform', { 'Accept-Encoding': 'gzip' })).res.headers.get('content-encoding')).toBeNull();
    expect((await get('/json', { 'Accept-Encoding': 'gzip', Range: 'bytes=0-9' })).res.headers.get('content-encoding')).toBeNull();
    expect((await get('/json', { 'Accept-Encoding': 'gzip' }, 'HEAD')).res.headers.get('content-encoding')).toBeNull();
    expect((await get('/events', { 'Accept-Encoding': 'gzip' })).res.headers.get('content-encoding')).toBeNull(); // event streams are never held back
  });

  it('compresses an answer whose headers are all given to writeHead, and keeps those headers', async () => {
    const out = await get('/write-head', { 'Accept-Encoding': 'br' });
    expect(out.res.headers.get('content-encoding')).toBe('br');
    expect(out.res.headers.get('x-custom')).toBe('kept');
    expect(brotliDecompressSync(out.body).toString()).toBe(html);
  });

  it('does not stall on a large body piped into the response', async () => {
    const out = await get('/large-piped', { 'Accept-Encoding': 'br' });
    expect(out.res.headers.get('content-encoding')).toBe('br');
    expect(brotliDecompressSync(out.body).toString()).toContain('function f3999(){return 3999*3999;}');
  }, 10_000);

  it('compresses a streamed answer too', async () => {
    const out = await get('/stream', { 'Accept-Encoding': 'gzip' });
    expect(out.res.headers.get('content-encoding')).toBe('gzip');
    expect(gunzipSync(out.body).toString()).toMatch(/^line 0 of a streamed answer\n[\s\S]*line 199[\s\S]*done\n$/);
  });
});
