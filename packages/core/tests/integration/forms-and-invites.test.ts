import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';

describe('forms (G1, G3) and user invitations (G2)', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  let cookie = '';
  const outbox: MailMessage[] = [];
  let mailFails = false;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-forms-invites-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    setMailTransport(async (m) => {
      if (mailFails) throw new Error('SMTP down');
      outbox.push(m);
      return { sent: true };
    });
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', {
      siteTitle: 'Forms',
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
    setMailTransport(null);
    server?.close();
    closeDatabase();
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('G1: emails the notify address on submit, and a mail failure never breaks the submit', async () => {
    const created = await send('POST', '/api/v1/forms', {
      name: 'Leads',
      slug: 'leads',
      notifyEmail: 'owner@example.com',
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true },
        { key: 'msg', label: 'Message', type: 'textarea', required: false },
        { key: 'mail', label: 'Email', type: 'email', required: false },
      ],
    });
    expect(created.status).toBe(201);

    outbox.length = 0;
    expect((await send('POST', '/api/v1/forms/leads/submit', { name: 'Ada', msg: 'Hello there', mail: 'ada@example.com' }, false)).status).toBe(200);
    await waitFor(() => outbox.length > 0);
    expect(outbox[0]).toMatchObject({ to: 'owner@example.com' });
    expect(outbox[0]!.subject).toContain('Leads');
    expect(outbox[0]!.text).toContain('Name: Ada');
    expect(outbox[0]!.text).toContain('Message: Hello there');
    expect(outbox[0]!.replyTo).toBe('ada@example.com');

    mailFails = true;
    expect((await send('POST', '/api/v1/forms/leads/submit', { name: 'Bob' }, false)).status).toBe(200);
    mailFails = false;
  });

  it('G3: edits a form (slug fixed), exports CSV safely, and is off when the plugin is off', async () => {
    const form = ((await (await send('GET', '/api/v1/forms/leads')).json()) as { data: { form: { id: string } } }).data.form;
    const updated = await send('PUT', `/api/v1/forms/${form.id}`, {
      name: 'Sales leads',
      slug: 'renamed',
      notifyEmail: '',
      successMessage: 'Got it',
      fields: [
        { key: 'msg', label: 'Message', type: 'textarea', required: false },
        { key: 'name', label: 'Your name', type: 'text', required: true },
      ],
    });
    expect(updated.status).toBe(200);
    const after = ((await updated.json()) as { data: { form: Record<string, unknown> } }).data.form;
    expect(after).toMatchObject({ name: 'Sales leads', slug: 'leads', notifyEmail: null, successMessage: 'Got it' });
    expect((after.fields as Array<{ key: string }>).map((f) => f.key)).toEqual(['msg', 'name']);

    await send('POST', '/api/v1/forms/leads/submit', { name: '=HYPERLINK("http://x")', msg: 'He said "hi", ok' }, false);
    const csvRes = await send('GET', `/api/v1/forms/${form.id}/submissions.csv`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csv = await csvRes.text();
    expect(csv.split('\r\n')[0]).toBe('Submitted at,Message,Your name');
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain('"He said ""hi"", ok"');
    expect((await send('GET', `/api/v1/forms/${form.id}/submissions.csv`, undefined, false)).status).toBe(401);

    const paged = await (await send('GET', `/api/v1/forms/${form.id}/submissions?limit=1&page=1`)).json() as {
      data: { items: unknown[] };
      meta: { pagination: { total: number; page: number; limit: number; totalPages: number } };
    };
    expect(paged.data.items).toHaveLength(1);
    expect(paged.meta.pagination).toMatchObject({ page: 1, limit: 1 });
    expect(paged.meta.pagination.total).toBeGreaterThanOrEqual(3);
    expect(paged.meta.pagination.totalPages).toBe(paged.meta.pagination.total);

    expect((await send('POST', '/api/v1/plugins/form-builder/toggle', {})).status).toBe(200);
    expect((await send('POST', '/api/v1/forms/leads/submit', { name: 'Off' }, false)).status).toBe(404);
    expect((await send('GET', '/api/v1/forms')).status).toBe(404);
    expect((await send('POST', '/api/v1/plugins/form-builder/toggle', {})).status).toBe(200);
    expect((await send('POST', '/api/v1/forms/leads/submit', { name: 'On' }, false)).status).toBe(200);
  });

  it('G2: invites a user by email; they set a password and can sign in', async () => {
    outbox.length = 0;
    const res = await send('POST', '/api/v1/users/invite', { email: 'New.Writer@Example.com', displayName: 'New Writer', roleId: 'author' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { user: { username: string; status: string }; emailed: boolean; inviteLink?: string } };
    expect(body.data).toMatchObject({ emailed: true, user: { status: 'pending', username: 'new.writer' } });
    expect(body.data.inviteLink).toBeUndefined();
    expect(outbox[0]).toMatchObject({ to: 'new.writer@example.com' });
    const link = /(http\S+invite=1\S*)/.exec(outbox[0]!.text)?.[1] ?? '';
    const token = decodeURIComponent(/token=([^&\s]+)/.exec(link)?.[1] ?? '');
    expect(token.length).toBeGreaterThan(20);

    // Not usable before the password is set.
    expect((await send('POST', '/api/v1/auth/login', { email: 'new.writer@example.com', password: 'whatever' }, false)).status).not.toBe(200);
    const accepted = await send('POST', '/api/v1/auth/password-reset/confirm', { token, newPassword: 'Writer123!pass' }, false);
    expect(accepted.status).toBe(200);
    // Signed in at once with the first password.
    const session = (accepted.headers.get('set-cookie') ?? '').split(';')[0]!;
    const me = (await (await fetch(`${baseUrl}/api/v1/auth/me`, { headers: { Cookie: session } })).json()) as { data: { user: { username: string } } };
    expect(me.data.user.username).toBe('new.writer');
    expect((await send('POST', '/api/v1/auth/login', { email: 'new.writer@example.com', password: 'Writer123!pass' }, false)).status).toBe(200);

    expect((await send('POST', '/api/v1/users/invite', { email: 'new.writer@example.com', roleId: 'author' })).status).toBe(409);
    expect((await send('POST', '/api/v1/users/invite', { email: 'x@example.com', roleId: 'nope' })).status).toBe(400);
    expect((await send('POST', '/api/v1/users/invite', { email: 'y@example.com', roleId: 'author' }, false)).status).toBe(401);
  });

  it('G2: without email configured, the admin gets the invite link to share', async () => {
    setMailTransport(null);
    const res = await send('POST', '/api/v1/users/invite', { email: 'nomail@example.com', roleId: 'author' });
    const body = (await res.json()) as { data: { emailed: boolean; inviteLink?: string } };
    expect(body.data.emailed).toBe(false);
    expect(body.data.inviteLink).toMatch(/\/admin\/reset-password\?token=.+&invite=1$/);
    setMailTransport(async (m) => {
      outbox.push(m);
      return { sent: true };
    });
  });
});
