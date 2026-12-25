import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requestId } from '../../src/server/middleware/request-id.js';

describe('request id + envelope stamping', () => {
  let server: Server;
  let url: string;
  beforeAll(async () => {
    const app = express();
    app.use(requestId());
    app.get('/env', (_q, r) => void r.json({ success: true, data: [], meta: { timestamp: 'x', version: '9.9.9' } }));
    app.get('/plain', (_q, r) => void r.json({ hello: 'world' }));
    app.get('/list', (_q, r) => void r.json([1, 2]));
    await new Promise<void>((ok) => { server = app.listen(0, ok); });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());

  it('puts the header id and version into meta', async () => {
    const res = await fetch(`${url}/env`);
    const body = await res.json();
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.meta.requestId).toBe(res.headers.get('x-request-id'));
    expect(body.meta.version).toBe(res.headers.get('x-mayo-version'));
    expect(body.meta.version).not.toBe('9.9.9');
  });
  it('reuses a safe incoming id and rejects an unsafe one', async () => {
    const ok = await fetch(`${url}/env`, { headers: { 'x-request-id': 'trace-12345678' } });
    expect(ok.headers.get('x-request-id')).toBe('trace-12345678');
    const bad = await fetch(`${url}/env`, { headers: { 'x-request-id': 'a b<script>' } });
    expect(bad.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('leaves non-envelope bodies alone', async () => {
    expect(await (await fetch(`${url}/plain`)).json()).toEqual({ hello: 'world' });
    expect(await (await fetch(`${url}/list`)).json()).toEqual([1, 2]);
  });
});
