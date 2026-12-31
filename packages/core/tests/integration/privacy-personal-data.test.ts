import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { sqlFor } from '../../src/server/services/schema/model-service.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';
import { anonymiseOldCommentIps, purgeOldFormSubmissions, purgeOldSpamComments } from '../../src/server/services/privacy/personal-data.js';
import { runCli } from '../../src/server/cli.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';

interface ExportData {
  subject: { email: string };
  user: unknown;
  comments: Array<Record<string, unknown>>;
  formSubmissions: Array<{ id: string; data: unknown }>;
  posts: unknown[];
  sessions: Array<Record<string, unknown>>;
  applicationPasswords: unknown[];
  plugins: unknown;
}
interface EraseData { formSubmissionsDeleted: number }

// Tasks 126/127 (#14/#111 personal-data export + erasure, retention, plugin hooks),
// 120 leftovers (zero-cookie anonymous visit) and 128 (AI crawlers switch).
describe('privacy: personal data, retention, AI crawlers', () => {
  let siteDir: string;
  let server: Server;
  let base: string;
  let cookie = '';
  let managerCookie = '';
  let personId = '';
  let erasedHookEmail = '';
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: base, ...(auth && cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const sql = () => sqlFor(getDatabase(process.env.DATABASE_PATH!));

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-privacy-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await send('POST', '/api/v1/setup/install', { siteTitle: 'P', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'Password123!' }, false);
    const login = await send('POST', '/api/v1/auth/login', { email: 'admin', password: 'Password123!' }, false);
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');

    const created = await send('POST', '/api/v1/users', {
      username: 'person', email: 'Person@Example.com', displayName: 'Pat Person',
      password: 'Password123!', roleId: 'author',
    });
    expect(created.status).toBe(201);
    personId = ((await created.json()) as { data: { user: { id: string } } }).data.user.id;

    const manager = await send('POST', '/api/v1/users', {
      username: 'manager', email: 'manager@example.com', displayName: 'Manager',
      password: 'Password123!', roleId: 'admin',
    });
    expect(manager.status).toBe(201);
    const managerLogin = await send('POST', '/api/v1/auth/login', { email: 'manager@example.com', password: 'Password123!' }, false);
    managerCookie = (managerLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(managerCookie).not.toBe('');

    const now = new Date().toISOString();
    const s = sql();
    await s.run("INSERT INTO posts (id, post_type_slug, title, slug, status, author_id, content_blocks, created_at, updated_at) VALUES ('p1', 'post', 'Hello', 'hello', 'published', ?, '[]', ?, ?)", [personId, now, now]);
    await s.run("INSERT INTO comments (id, post_id, author_name, author_email, user_id, content, status, ip_address, created_at) VALUES ('c1', 'p1', 'Pat Person', 'person@example.com', ?, 'Nice post', 'approved', '203.0.113.9', ?)", [personId, now]);
    await s.run("INSERT INTO comments (id, post_id, author_name, author_email, content, status, created_at) VALUES ('c2', 'p1', 'Guest', 'guest@example.com', 'Guest words', 'approved', ?)", [now]);
    await s.run("INSERT INTO forms (id, name, slug, fields_json, created_at, updated_at) VALUES ('f1', 'Contact', 'contact', '[]', ?, ?)", [now, now]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, ip_address, created_at) VALUES ('s1', 'f1', ?, '203.0.113.9', ?)", [JSON.stringify({ email: 'person@example.com', message: 'hi' }), now]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, created_at) VALUES ('s-old', 'f1', ?, '2020-01-01T00:00:00.000Z')", [JSON.stringify({ email: 'old@example.com' })]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, created_at) VALUES ('s-jo', 'f1', ?, ?)", [JSON.stringify({ email: 'jo@gmail.com', message: 'mine' }), now]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, created_at) VALUES ('s-jo-message', 'f1', ?, ?)", [JSON.stringify({ message: 'Write to Jo@Gmail.com please.' }), now]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, created_at) VALUES ('s-bajo', 'f1', ?, ?)", [JSON.stringify({ email: 'bajo@gmail.com', message: 'not jo' }), now]);
    await s.run("INSERT INTO form_submissions (id, form_id, data_json, created_at) VALUES ('s-jo-suffix', 'f1', ?, ?)", [JSON.stringify({ email: 'jo@gmail.com.evil.example', message: 'not jo either' }), now]);
    await s.run("INSERT INTO sessions (id, user_id, ip_address, user_agent, expires_at, created_at) VALUES ('sess1', ?, '203.0.113.9', 'TestBrowser', '2999-01-01T00:00:00.000Z', ?)", [personId, now]);
    await s.run("INSERT INTO application_passwords (id, user_id, name, token_hash, created_at) VALUES ('ap1', ?, 'phone', 'secrethashvalue', ?)", [personId, now]);

    pluginEngine.filters.on('privacy_export_data', async (value: unknown) => ({
      ...(value as Record<string, unknown>), demo: { note: 'plugin-held data' },
    }), 10, 'privacy-demo');
    pluginEngine.hooks.on('privacy_erase', async (payload: { email: string }) => { erasedHookEmail = payload.email; }, 10, 'privacy-demo');
  });

  afterAll(async () => {
    pluginEngine.removeAllForPlugin('privacy-demo');
    closeDatabase();
    await new Promise<void>((r) => server.close(() => r()));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR; else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = prev.db;
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('sets no cookie for an anonymous visitor (120)', async () => {
    for (const path of ['/', '/robots.txt']) {
      const res = await fetch(base + path);
      expect(res.headers.get('set-cookie'), path).toBeNull();
    }
  });

  it('exports everything held about a person, without secrets, plus plugin data (126/127)', async () => {
    const res = await send('POST', '/api/v1/users/privacy/export', { email: 'person@example.com' });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('secrethashvalue');
    expect(text).not.toContain('passwordHash');
    expect(text).not.toContain('tokenHash');
    const data = (JSON.parse(text) as { data: ExportData }).data;
    expect(data.subject.email).toBe('person@example.com');
    expect(data.user).toMatchObject({ username: 'person', displayName: 'Pat Person' });
    expect(data.comments).toHaveLength(1);
    expect(data.comments[0]).toMatchObject({ content: 'Nice post', authorEmail: 'person@example.com' });
    expect(data.formSubmissions).toHaveLength(1);
    expect(data.formSubmissions[0].data).toMatchObject({ message: 'hi' });
    expect(data.posts).toEqual([expect.objectContaining({ slug: 'hello', status: 'published' })]);
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]).not.toHaveProperty('id');
    expect(data.applicationPasswords).toEqual([expect.objectContaining({ name: 'phone' })]);
    expect(data.plugins).toEqual({ demo: { note: 'plugin-held data' } });
  });

  it('editorial notes: exported for the person, and erasing takes the name out but keeps the words', async () => {
    const made = await send('POST', '/api/v1/users', { username: 'eddie', email: 'ed@example.com', displayName: 'Eddie Editor', password: 'Password123!', roleId: 'author' });
    const edId = ((await made.json()) as { data: { user: { id: string } } }).data.user.id;
    const s = sql();
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    const put = (key: string, value: unknown) =>
      execRun(db.insert(schemaFor(db).siteSettings).values({ key, value: JSON.stringify(value), isPublic: false }));
    await put('post_assignment:p1', { assigneeId: edId, assigneeName: 'Eddie Editor', note: 'Check the facts', assignedBy: 'x', assignedAt: 'x' });
    await put('post_review:p1', [
      { id: 'r1', authorId: edId, authorName: 'Eddie Editor', body: 'Too long', resolved: false, createdAt: 'x' },
      { id: 'r2', authorId: 'other', authorName: 'Olive Other', body: 'Fine', resolved: false, createdAt: 'x' },
    ]);
    await put('post_lock:p1', { userId: edId, displayName: 'Eddie Editor', lockedAt: 'x', expiresAt: '2999-01-01T00:00:00.000Z' });
    await put(`post_autosave:p1:${edId}`, { title: 'Draft', savedAt: 'x' });
    await put('post_autosave:p1:other', { title: 'Keep', savedAt: 'x' });

    const exported = ((await (await send('POST', '/api/v1/users/privacy/export', { email: 'ed@example.com' })).json()) as { data: Record<string, unknown> }).data;
    expect(exported.assignments).toEqual([expect.objectContaining({ postId: 'p1', note: 'Check the facts' })]);
    expect(exported.reviewComments).toEqual([expect.objectContaining({ postId: 'p1', body: 'Too long' })]);

    expect((await send('POST', '/api/v1/users/privacy/erase', { email: 'ed@example.com', confirm: true })).status).toBe(200);
    const left = JSON.stringify((await s.all('SELECT * FROM site_settings')).filter((r) => String(r.key).startsWith('post_')));
    expect(left).not.toContain('Eddie Editor');
    for (const kept of ['Check the facts', 'Too long', 'Olive Other', 'Keep', 'Deleted user']) expect(left).toContain(kept);
    expect(left).not.toContain('post_lock:');
    expect(left).not.toContain(`post_autosave:p1:${edId}`);
  });

  it('exports a comment-only guest and rejects bad input and anonymous callers', async () => {
    const guest = await send('POST', '/api/v1/users/privacy/export', { email: 'guest@example.com' });
    expect(guest.status).toBe(200);
    const data = ((await guest.json()) as { data: ExportData }).data;
    expect(data.user).toBeNull();
    expect(data.comments).toHaveLength(1);
    expect((await send('POST', '/api/v1/users/privacy/export', { email: 'not-an-email' })).status).toBe(400);
    expect((await send('POST', '/api/v1/users/privacy/export', { email: 'person@example.com' }, false)).status).toBeGreaterThanOrEqual(401);
  });

  it('matches form submissions by exact email only, never a substring of another address', async () => {
    const res = await send('POST', '/api/v1/users/privacy/export', { email: 'jo@gmail.com' });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: ExportData }).data;
    expect(data.formSubmissions.map((s: { id: string }) => s.id).sort()).toEqual(['s-jo', 's-jo-message']);
    expect(JSON.stringify(data.formSubmissions)).not.toContain('bajo@gmail.com');

    const erased = await send('POST', '/api/v1/users/privacy/erase', { email: 'jo@gmail.com', confirm: true });
    expect(erased.status).toBe(200);
    expect(((await erased.json()) as { data: EraseData }).data.formSubmissionsDeleted).toBe(2);
    const left = (await sql().all("SELECT id FROM form_submissions WHERE id IN ('s-jo', 's-jo-message', 's-bajo', 's-jo-suffix') ORDER BY id")) as Array<{ id: string }>;
    expect(left.map((r) => r.id)).toEqual(['s-bajo', 's-jo-suffix']);
  });

  it('only a super-admin can erase; a users:manage admin is refused and nothing is deleted', async () => {
    const asManager = (path: string, body: unknown) => fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, Cookie: managerCookie },
      body: JSON.stringify(body),
    });
    // Export stays a users:manage action; erasing is super-admin only.
    expect((await asManager('/api/v1/users/privacy/export', { email: 'guest@example.com' })).status).toBe(200);
    // But export follows the same target-rank rule as editing an account: a
    // users:manage admin cannot export a super-admin's personal data.
    expect((await asManager('/api/v1/users/privacy/export', { email: 'admin@example.com' })).status).toBe(403);
    const refused = await asManager('/api/v1/users/privacy/erase', { email: 'guest@example.com', confirm: true });
    expect(refused.status).toBe(403);
    const comment = (await sql().all("SELECT author_name FROM comments WHERE id = 'c2'"))[0] as Record<string, string>;
    expect(comment.author_name).toBe('Guest');
  });

  it('AI crawler switch writes robots.txt rules; retention setting is stored (128/127)', async () => {
    expect(await (await fetch(`${base}/robots.txt`)).text()).not.toContain('GPTBot');
    const put = await send('PATCH', '/api/v1/settings', { aiCrawlersAllowed: false, formSubmissionRetentionDays: 30 });
    expect(put.status).toBe(200);
    const settings = ((await (await send('GET', '/api/v1/settings')).json()) as { data: Record<string, unknown> }).data;
    expect(settings.aiCrawlersAllowed).toBe(false);
    expect(settings.formSubmissionRetentionDays).toBe(30);
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    for (const bot of ['GPTBot', 'ClaudeBot', 'CCBot', 'Google-Extended', 'PerplexityBot']) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
    expect(robots).toContain('Sitemap:');
    await send('PATCH', '/api/v1/settings', { aiCrawlersAllowed: true });
    expect(await (await fetch(`${base}/robots.txt`)).text()).not.toContain('GPTBot');
  });

  it('retention purge deletes only submissions past the limit, 0 keeps all', async () => {
    const db = getDatabase(process.env.DATABASE_PATH!).db;
    expect(await purgeOldFormSubmissions(db, 0)).toBe(0);
    expect(await purgeOldFormSubmissions(db, 30)).toBe(1);
    expect(await sql().all("SELECT id FROM form_submissions WHERE id = 's-old'")).toHaveLength(0);
    expect(await sql().all("SELECT id FROM form_submissions WHERE id = 's1'")).toHaveLength(1);
  });

  it('comment retention clears old IPs and deletes old spam/trash only; per-crawler setting works (120/127/128)', async () => {
    const s = sql();
    await s.run("INSERT INTO comments (id, post_id, author_name, author_email, content, status, ip_address, created_at) VALUES ('c-old-ip', 'p1', 'Old', 'old@example.com', 'old words', 'approved', '203.0.113.7', '2020-01-01T00:00:00.000Z')");
    await s.run("INSERT INTO comments (id, post_id, author_name, author_email, content, status, created_at) VALUES ('c-old-spam', 'p1', 'Spam', 'spam@example.com', 'spam', 'spam', '2020-01-01T00:00:00.000Z')");
    await s.run("INSERT INTO comments (id, post_id, author_name, author_email, content, status, created_at) VALUES ('c-old-pending', 'p1', 'Wait', 'wait@example.com', 'wait', 'pending', '2020-01-01T00:00:00.000Z')");
    const db = getDatabase(process.env.DATABASE_PATH!).db;
    expect(await anonymiseOldCommentIps(db, 0)).toBe(0);
    expect(await purgeOldSpamComments(db, 0)).toBe(0);
    expect(await anonymiseOldCommentIps(db, 30)).toBeGreaterThanOrEqual(1);
    const kept = (await s.all("SELECT ip_address, content FROM comments WHERE id = 'c-old-ip'"))[0] as Record<string, unknown>;
    expect(kept).toMatchObject({ ip_address: null, content: 'old words' });
    expect(await purgeOldSpamComments(db, 30)).toBe(1);
    expect(await s.all("SELECT id FROM comments WHERE id = 'c-old-spam'")).toHaveLength(0);
    expect(await s.all("SELECT id FROM comments WHERE id = 'c-old-pending'")).toHaveLength(1);

    const put = await send('PATCH', '/api/v1/settings', { aiCrawlersAllowed: true, aiCrawlersBlocked: ['GPTBot'], commentIpRetentionDays: 90, commentSpamRetentionDays: 7 });
    expect(put.status).toBe(200);
    const settings = ((await (await send('GET', '/api/v1/settings')).json()) as { data: Record<string, unknown> }).data;
    expect(settings).toMatchObject({ aiCrawlersBlocked: ['GPTBot'], commentIpRetentionDays: 90, commentSpamRetentionDays: 7 });
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    expect(robots).toContain('User-agent: GPTBot');
    expect(robots).not.toContain('ClaudeBot');
    expect((await send('PATCH', '/api/v1/settings', { aiCrawlersBlocked: ['NotABot'] })).status).toBe(422);
    await send('PATCH', '/api/v1/settings', { aiCrawlersBlocked: [] });
  });

  it('plugin export/erase failures are reported, not silent (126/127)', async () => {
    pluginEngine.filters.on('privacy_export_data', async () => { throw new Error('export broke'); }, 20, 'privacy-broken');
    pluginEngine.hooks.on('privacy_erase', async () => { throw new Error('erase broke'); }, 20, 'privacy-broken');
    try {
      const exported = await send('POST', '/api/v1/users/privacy/export', { email: 'guest@example.com' });
      expect(exported.status).toBe(200);
      const edata = ((await exported.json()) as { data: { pluginFailures: Array<{ plugin: string }> } }).data;
      expect(edata.pluginFailures).toEqual([{ plugin: 'privacy-broken', error: 'export broke' }]);
      const erased = await send('POST', '/api/v1/users/privacy/erase', { email: 'nobody@example.com', confirm: true });
      expect(erased.status).toBe(200);
      const rdata = ((await erased.json()) as { data: { pluginFailures: Array<{ plugin: string }> } }).data;
      expect(rdata.pluginFailures).toEqual([{ plugin: 'privacy-broken', error: 'erase broke' }]);
    } finally {
      pluginEngine.removeAllForPlugin('privacy-broken');
    }
  });

  it('erase needs confirm, refuses the caller, then anonymises and revokes (127)', async () => {
    expect((await send('POST', '/api/v1/users/privacy/erase', { email: 'person@example.com' })).status).toBe(400);
    expect((await send('POST', '/api/v1/users/privacy/erase', { email: 'admin@example.com', confirm: true })).status).toBe(422);

    const res = await send('POST', '/api/v1/users/privacy/erase', { email: 'person@example.com', confirm: true });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: EraseData }).data;
    expect(data).toMatchObject({ userAnonymised: true, commentsAnonymised: 1, formSubmissionsDeleted: 1, sessionsRevoked: 1 });

    const s = sql();
    const user = (await s.all('SELECT username, email, display_name, status FROM users WHERE id = ?', [personId]))[0] as Record<string, string>;
    expect(user.display_name).toBe('Deleted user');
    expect(user.email).not.toContain('person@example.com');
    expect(user.username).not.toBe('person');
    expect(user.status).toBe('suspended');
    const comment = (await s.all("SELECT author_name, author_email, ip_address, content FROM comments WHERE id = 'c1'"))[0] as Record<string, string>;
    expect(comment).toMatchObject({ author_name: 'Deleted user', content: 'Nice post' });
    expect(comment.author_email).not.toContain('person@example.com');
    expect(comment.ip_address).toBeNull();
    expect(await s.all("SELECT id FROM form_submissions WHERE id = 's1'")).toHaveLength(0);
    expect(await s.all('SELECT id FROM sessions WHERE user_id = ?', [personId])).toHaveLength(0);
    expect(await s.all('SELECT id FROM application_passwords WHERE user_id = ?', [personId])).toHaveLength(0);
    // The post stays, now by the deleted user.
    expect(await s.all("SELECT id FROM posts WHERE id = 'p1'")).toHaveLength(1);
    expect(erasedHookEmail).toBe('person@example.com');
    const audit = await s.all("SELECT action FROM audit_log WHERE action = 'privacy.erased'");
    expect(audit.length).toBeGreaterThanOrEqual(1);
    // Old login no longer works.
    expect((await send('POST', '/api/v1/auth/login', { email: 'person@example.com', password: 'Password123!' }, false)).status).toBeGreaterThanOrEqual(400);
  });

  it('CLI exports as JSON and refuses to erase without --yes (126)', async () => {
    const out = await runCli(['privacy:export', 'guest@example.com'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect(JSON.parse(out).comments).toHaveLength(1);
    await expect(runCli(['privacy:erase', 'guest@example.com'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }))
      .rejects.toThrow(/--yes/);
    const erased = await runCli(['privacy:erase', 'guest@example.com', '--yes'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect(erased).toContain('comments anonymised: 1');
    const comment = (await sql().all("SELECT author_name FROM comments WHERE id = 'c2'"))[0] as Record<string, string>;
    expect(comment.author_name).toBe('Deleted user');
  });

  it('refuses to erase the last active super-admin even when erased/suspended super-admins exist', async () => {
    const second = await send('POST', '/api/v1/users', {
      username: 'second', email: 'second@example.com', displayName: 'Second',
      password: 'Password123!', roleId: 'super-admin',
    });
    expect(second.status).toBe(201);
    // Erasing the second super-admin is fine while the first is active; the
    // erased row keeps the super-admin role but is suspended.
    expect((await send('POST', '/api/v1/users/privacy/erase', { email: 'second@example.com', confirm: true })).status).toBe(200);
    // Now admin@example.com is the only ACTIVE super-admin. The erased row
    // must not count, so even the CLI cannot erase the last active one.
    await expect(runCli(['privacy:erase', 'admin@example.com', '--yes'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }))
      .rejects.toThrow(/only super admin|lock everyone out/i);
    const admin = (await sql().all("SELECT email, status FROM users WHERE email = 'admin@example.com'"))[0] as Record<string, string>;
    expect(admin).toMatchObject({ email: 'admin@example.com', status: 'active' });
  });
});
