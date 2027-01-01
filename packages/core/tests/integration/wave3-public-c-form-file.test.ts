import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

// Task 130 (server side): a visitor can attach a file to a form; it is stored
// privately and only a forms manager can download it.

describe('private form file upload over HTTP (task 130)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-form-file-http-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Apply',
      tagline: 't',
      adminUsername: 'admin',
      adminEmail: 'admin@example.com',
      adminPassword: 'SuperSecret123!',
      databaseType: 'sqlite',
      branding: { brandName: 'Mayo', primaryColor: '#3b82f6' },
    });
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'SuperSecret123!' });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('accepts a multipart upload, keeps it off /uploads, and serves it only to a manager', async () => {
    const created = await send('POST', '/api/v1/forms', {
      name: 'Apply',
      slug: 'apply',
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true },
        { key: 'resume', label: 'Resume', type: 'file', required: true },
      ],
    });
    expect(created.status).toBe(201);
    const form = ((await created.json()) as { data: { form: { id: string } } }).data.form;

    // More file fields than the cap is refused at save time.
    const tooMany = await send('POST', '/api/v1/forms', {
      name: 'Many',
      slug: 'many',
      fields: Array.from({ length: 6 }, (_, i) => ({ key: `f${i}`, label: `F${i}`, type: 'file', required: false })),
    });
    expect(tooMany.status).toBe(400);

    const body = new FormData();
    body.set('name', 'Ada');
    body.set('resume', new Blob(['%PDF-hello'], { type: 'application/pdf' }), 'My Resume.pdf');
    const submitted = await fetch(`${baseUrl}/api/v1/forms/apply/submit`, { method: 'POST', body });
    expect(submitted.status).toBe(200);
    const submissionId = ((await submitted.json()) as { data: { submissionId: string } }).data.submissionId;

    const items = ((await (await send('GET', `/api/v1/forms/${form.id}/submissions`)).json()) as {
      data: { items: Array<{ data: Record<string, string> }> };
    }).data.items;
    const stored = items[0]!.data.resume!;
    expect(stored).toMatch(new RegExp(`^${submissionId}-resume-`));
    expect(existsSync(join(tempBaseDir, 'data', 'private-files', 'form-builder', stored))).toBe(true);
    // Not reachable as a public upload, under any spelling. (Without a built
    // front end the fall-through answers 503 rather than the 404 page; either
    // way the file bytes are never served.)
    for (const path of [`/uploads/${stored}`, `/uploads/../data/private-files/form-builder/${stored}`]) {
      const res = await fetch(`${baseUrl}${path}`);
      expect(res.status).not.toBe(200);
      expect(await res.text()).not.toContain('%PDF-hello');
    }

    const downloadPath = `/api/v1/forms/${form.id}/submissions/${submissionId}/files/resume`;
    expect((await send('GET', downloadPath, undefined, false)).status).toBe(401);
    const download = await fetch(`${baseUrl}${downloadPath}`, { headers: { Cookie: cookie } });
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toContain('application/octet-stream');
    expect(download.headers.get('content-disposition')).toContain('attachment');
    expect(download.headers.get('x-content-type-options')).toBe('nosniff');
    expect(download.headers.get('cache-control')).toContain('no-store');
    expect(await download.text()).toBe('%PDF-hello');
    // A text field, or another submission, downloads nothing.
    expect((await send('GET', `/api/v1/forms/${form.id}/submissions/${submissionId}/files/name`)).status).toBe(404);
    expect((await send('GET', `/api/v1/forms/${form.id}/submissions/nope/files/resume`)).status).toBe(404);

    // A browser post (Accept: text/html) still gets the thank-you page, and
    // an untouched file input is "no file chosen", so the required field fails.
    const browser = new FormData();
    browser.set('name', 'Bob');
    browser.set('resume', new Blob(['']), '');
    const page = await fetch(`${baseUrl}/api/v1/forms/apply/submit`, {
      method: 'POST',
      headers: { Accept: 'text/html' },
      body: browser,
    });
    expect(page.status).toBe(400);
    expect(await page.text()).toContain('Resume');
  });

  it('refuses a dangerous type and an oversized file over multipart', async () => {
    const bad = new FormData();
    bad.set('name', 'Eve');
    bad.set('resume', new Blob(['<script>1</script>'], { type: 'text/html' }), 'x.html');
    expect((await fetch(`${baseUrl}/api/v1/forms/apply/submit`, { method: 'POST', body: bad })).status).toBe(400);

    const big = new FormData();
    big.set('name', 'Eve');
    big.set('resume', new Blob([Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)])]), 'big.pdf');
    expect((await fetch(`${baseUrl}/api/v1/forms/apply/submit`, { method: 'POST', body: big })).status).toBe(413);
  });
});
