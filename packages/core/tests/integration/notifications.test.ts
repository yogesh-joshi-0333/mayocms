import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { eq } from 'drizzle-orm';
import { execRun } from '../../src/server/db/async-adapter.js';
import { users } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import {
  notify,
  safeNotificationLink,
  sendNotificationDigests,
  unsubscribeUrl,
  userIdsWithPermission,
} from '../../src/server/services/notifications/notification-service.js';

// Tasks 79/80: bell rows, preferences, instant email, digest, unsubscribe.
describe('notification centre (tasks 79/80)', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  const cookies: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const sent: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const send = (who: string, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, ...(cookies[who] ? { Cookie: cookies[who] } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = async (who: string) => {
    const res = await send('', 'POST', '/api/v1/auth/login', { email: who, password: 'SuperSecret123!' });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const me = (await (await send(who, 'GET', '/api/v1/auth/me')).json()) as { data: { user: { id: string } } };
    ids[who] = me.data.user.id;
  };
  type List = { data: { items: Array<{ id: string; title: string; readAt: string | null }>; total: number; unread: number } };
  const list = async (who: string, query = '') => (await (await send(who, 'GET', `/api/v1/notifications${query}`)).json()) as List;
  const db = () => getDatabase(process.env.DATABASE_PATH!).db;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-notifications-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    setMailTransport(async (m) => { sent.push(m); return { sent: true }; });
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('', 'POST', '/api/v1/setup/install', { siteTitle: 'N', adminUsername: 'owner', adminEmail: 'owner@n.test', adminPassword: 'SuperSecret123!' });
    await login('owner');
    await send('owner', 'POST', '/api/v1/users', { username: 'writer', email: 'writer@n.test', displayName: 'W', password: 'SuperSecret123!', roleId: 'author' });
    await login('writer');
  });
  afterAll(async () => {
    setMailTransport(null);
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('backup-failure style notice: bell row plus instant email with unsubscribe link', async () => {
    const admins = await userIdsWithPermission(db(), 'settings:manage');
    expect(admins).toContain(ids.owner);
    expect(admins).not.toContain(ids.writer);
    const before = sent.length;
    const result = await notify(db(), {
      userIds: admins, category: 'system', title: 'Automated backup failed',
      body: 'Disk full.', link: '/admin/tools',
    });
    expect(result.created).toBe(admins.length);
    expect(result.emailed).toBe(admins.length);
    const mail = sent[before]!;
    expect(mail.subject).toBe('Automated backup failed');
    expect(mail.text).toContain('Stop these emails:');
    expect(mail.text).toContain('/api/v1/notifications/unsubscribe?');

    const mine = await list('owner');
    expect(mine.data.unread).toBe(1);
    expect(mine.data.items[0]!.title).toBe('Automated backup failed');
    // Another person's bell stays empty: rows are never shared.
    expect((await list('writer')).data.total).toBe(0);
  });

  it('mark read and mark all read only touch my rows', async () => {
    await notify(db(), { userIds: [ids.owner!], category: 'jobs', title: 'Job dead', link: 'https://evil.example/x' });
    const mine = await list('owner', '?unread=1');
    expect(mine.data.unread).toBe(2);
    // Off-site links are dropped, never stored.
    expect(safeNotificationLink('https://evil.example/x')).toBeNull();
    expect(safeNotificationLink('//evil.example/x')).toBeNull();
    expect(safeNotificationLink('/admin/tools')).toBe('/admin/tools');

    const first = mine.data.items[0]!;
    const marked = (await (await send('writer', 'POST', `/api/v1/notifications/${first.id}/read`)).json()) as { data: { marked: number } };
    expect(marked.data.marked).toBe(0); // not the writer's row
    expect((await list('owner')).data.unread).toBe(2);

    await send('owner', 'POST', `/api/v1/notifications/${first.id}/read`);
    expect((await list('owner')).data.unread).toBe(1);
    await send('owner', 'POST', '/api/v1/notifications/read-all');
    expect((await list('owner')).data.unread).toBe(0);
  });

  it('preferences: digest waits, off creates nothing, defaults are filled in', async () => {
    const prefs = (await (await send('owner', 'GET', '/api/v1/notifications/preferences')).json()) as {
      data: { items: Array<{ category: string; inApp: boolean; emailMode: string }> };
    };
    expect(prefs.data.items).toHaveLength(4);
    expect(prefs.data.items.every((p) => p.inApp && p.emailMode === 'instant')).toBe(true);
    expect((await send('owner', 'PUT', '/api/v1/notifications/preferences', { category: 'nope', emailMode: 'off' })).status).toBe(400);

    await send('owner', 'PUT', '/api/v1/notifications/preferences', { category: 'comments', emailMode: 'digest' });
    const before = sent.length;
    await notify(db(), { userIds: [ids.owner!], category: 'comments', title: 'New comment on "Hi"', body: 'Nice post.' });
    expect(sent.length).toBe(before); // digest, not instant
    const digest = await sendNotificationDigests(db());
    expect(digest.sent).toBe(1);
    expect(sent[before]!.subject).toContain('digest');
    expect(sent[before]!.text).toContain('New comment on "Hi"');
    // Running the digest again sends nothing twice.
    expect((await sendNotificationDigests(db())).sent).toBe(0);

    await send('owner', 'PUT', '/api/v1/notifications/preferences', { category: 'updates', inApp: false, emailMode: 'off' });
    const totalBefore = (await list('owner')).data.total;
    const skipped = await notify(db(), { userIds: [ids.owner!], category: 'updates', title: 'Update available' });
    expect(skipped).toEqual({ created: 0, emailed: 0, skipped: 1 });
    expect((await list('owner')).data.total).toBe(totalBefore);
  });

  it('one-click unsubscribe works without login and only with the right signature', async () => {
    const url = new URL(await unsubscribeUrl(db(), ids.owner!, 'system'));
    const path = `${url.pathname}${url.search}`;
    expect((await send('', 'GET', path.replace(/token=[^&]+/, 'token=forged'))).status).toBe(400);
    const ok = await send('', 'GET', path);
    expect(ok.status).toBe(200);
    const prefs = (await (await send('owner', 'GET', '/api/v1/notifications/preferences')).json()) as {
      data: { items: Array<{ category: string; emailMode: string }> };
    };
    expect(prefs.data.items.find((p) => p.category === 'system')!.emailMode).toBe('off');
    // Bell still works; only email stopped.
    const before = sent.length;
    await notify(db(), { userIds: [ids.owner!], category: 'system', title: 'Backup failed again' });
    expect(sent.length).toBe(before);
    expect((await list('owner', '?unread=1')).data.unread).toBeGreaterThan(0);
  });

  it('instant email waits as a digest while no mail server is configured, then delivers', async () => {
    const prevSmtp = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    setMailTransport(null);
    try {
      const before = sent.length;
      const result = await notify(db(), { userIds: [ids.writer!], category: 'jobs', title: 'Queued while mail was off' });
      expect(result.created).toBe(1);
      expect(result.emailed).toBe(0);
      expect(sent.length).toBe(before);
      // Mail gets configured later: the waiting notice is delivered, not lost.
      setMailTransport(async (m) => { sent.push(m); return { sent: true }; });
      const digest = await sendNotificationDigests(db());
      expect(digest.sent).toBe(1);
      expect(sent[before]!.to).toBe('writer@n.test');
      expect(sent[before]!.text).toContain('Queued while mail was off');
    } finally {
      setMailTransport(async (m) => { sent.push(m); return { sent: true }; });
      if (prevSmtp === undefined) delete process.env.SMTP_HOST;
      else process.env.SMTP_HOST = prevSmtp;
    }
  });

  it('an unsubscribe link for a deleted account is refused, not a server error', async () => {
    await send('owner', 'POST', '/api/v1/users', { username: 'gone', email: 'gone@n.test', displayName: 'G', password: 'SuperSecret123!', roleId: 'author' });
    await login('gone');
    const url = new URL(await unsubscribeUrl(db(), ids.gone!, 'system'));
    await execRun(db().delete(users).where(eq(users.id, ids.gone!)));
    const res = await send('', 'GET', `${url.pathname}${url.search}`);
    expect(res.status).toBe(400);
  });

  it('anonymous callers cannot read the bell or preferences', async () => {
    expect((await send('', 'GET', '/api/v1/notifications')).status).toBe(401);
    expect((await send('', 'GET', '/api/v1/notifications/preferences')).status).toBe(401);
  });
});
