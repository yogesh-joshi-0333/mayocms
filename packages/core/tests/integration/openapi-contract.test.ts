import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { buildOpenApi } from '../../src/server/http/openapi.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

type Op = { security?: Array<Record<string, unknown>>; responses: Record<string, unknown>; requestBody?: unknown };
const doc = buildOpenApi();
const op = (method: string, path: string) => doc.paths[path]![method] as unknown as Op;

describe('the OpenAPI description says what the server does', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-openapi-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${base}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ siteTitle: 'O', adminUsername: 'admin', adminEmail: 'a@o.test', adminPassword: 'Password123' }),
    });
  }, 120_000);
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('marks exactly the operations that need a sign-in', async () => {
    const wrong: string[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, raw] of Object.entries(methods)) {
        const { security } = raw as unknown as Op;
        // An empty requirement in the list means signing in is optional.
        const needsSignIn = Boolean(security) && !security!.some((s) => Object.keys(s).length === 0);
        resetRateLimiters();
        const res = await fetch(base + path.replace(/\{[^}]+\}/g, 'x'), {
          method: method.toUpperCase(),
          headers: { Origin: base, ...(method === 'get' ? {} : { 'Content-Type': 'application/json' }) },
          redirect: 'manual',
          ...(method === 'get' || method === 'delete' ? {} : { body: '{}' }),
        });
        const code = ((await res.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code;
        const asked = res.status === 401 && code === 'AUTH_UNAUTHORIZED';
        if (asked !== needsSignIn && !(asked && security)) wrong.push(`${method} ${path}: described ${needsSignIn ? 'signed in' : 'open'}, answered ${res.status} ${code ?? ''}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('gives 201 for operations that create something, and shows which ones take a body', () => {
    expect(Object.keys(op('post', '/api/v1/content/{postType}').responses)).toContain('201');
    expect(Object.keys(op('post', '/api/v1/content/{postType}').responses)).not.toContain('200');
    expect(Object.keys(op('get', '/api/v1/content/{postType}').responses)).toContain('200');
    expect(op('post', '/api/v1/auth/app-passwords').requestBody).toEqual({ content: { 'application/json': { schema: { type: 'object' } } } });
    expect(op('post', '/api/v1/media/upload').requestBody).toHaveProperty(['content', 'multipart/form-data']);
    expect(op('patch', '/api/v1/models/{model}/{id}').requestBody).toBeDefined();
    expect(op('post', '/api/v1/auth/logout').requestBody).toBeUndefined();
  });
});
