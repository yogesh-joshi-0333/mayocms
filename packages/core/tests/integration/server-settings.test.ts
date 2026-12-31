import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { getEnvConfig, loadEnvConfig } from '../../src/server/config/env.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { closeDatabase, getDatabase, schemaFor } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { aiTables } from '../../src/server/services/ai/proposals.js';
import { getPasskeyRelyingParty } from '../../src/server/services/auth/passkey-service.js';
import { listServerSettings, refreshServerSettings } from '../../src/server/services/system/server-settings.js';

const PASSWORD = 'mail-pass-7Q';
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SMTP_HOST', 'SITE_URL', 'MAX_UPLOAD_SIZE_MB'] as const;

interface Group {
  id: string;
  fields: Array<{ key: string; value: string; hasValue: boolean; locked: boolean; help: string; label: string }>;
}

/** Answers like a mail server and records every line it gets. */
function fakeSmtp(lines: string[]): TcpServer {
  return createTcpServer((sock) => {
    let inData = false;
    let buf = '';
    sock.on('error', () => undefined).write('220 fake\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (let at = buf.indexOf('\r\n'); at >= 0; at = buf.indexOf('\r\n')) {
        const line = buf.slice(0, at);
        buf = buf.slice(at + 2);
        lines.push(line);
        if (inData) {
          if (line !== '.') continue;
          inData = false;
          sock.write('250 queued\r\n');
        } else if (line.startsWith('EHLO')) sock.write('250-fake\r\n250-AUTH PLAIN\r\n250 OK\r\n');
        else if (line.startsWith('AUTH')) sock.write('235 ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          sock.write('354 go\r\n');
        } else if (line === 'QUIT') sock.end('221 bye\r\n');
        else sock.write('250 ok\r\n');
      }
    });
  });
}

describe('server settings in the admin', () => {
  let server: Server;
  let smtp: TcpServer;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  let admin: string;
  const lines: string[] = [];
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const api = async (path: string, cookie: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, data: (JSON.parse(text) as { data?: never }).data as never as Group[] & Record<string, unknown> };
  };
  const login = async (email: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Password123!' }) });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  };
  const save = (group: string, values: Record<string, unknown>, cookie = owner) => api(`/settings/server/${group}`, cookie, 'PUT', { values });
  const field = (groups: Group[], key: string) => groups.flatMap((g) => g.fields).find((f) => f.key === key)!;
  const mail = () => ({ SMTP_HOST: '127.0.0.1', SMTP_PORT: (smtp.address() as AddressInfo).port, SMTP_USER: 'mailer', SMTP_FROM: 'site@example.com' });

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-email-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    for (const k of ['SMTP_HOST', 'SITE_URL', 'MAX_UPLOAD_SIZE_MB']) delete process.env[k];
    process.env.SITE_URL = 'http://localhost:4444'; // what the installer writes: it must not lock the field
    loadEnvConfig(true);
    resetLoginRateLimits();
    smtp = fakeSmtp(lines);
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Mail', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    owner = await login('owner@example.com');
    const made = await api('/users', owner, 'POST', { username: 'second', email: 'second@example.com', password: 'Password123!', displayName: 'Second', roleId: 'admin' });
    expect(made.status, made.text).toBeLessThan(300);
    admin = await login('second@example.com');
  }, 60_000);

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    smtp.close();
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('is closed to everyone but a Super Admin', async () => {
    for (const cookie of [admin, '']) {
      const refused = cookie ? 403 : 401;
      expect((await api('/settings/server', cookie)).status).toBe(refused);
      expect((await save('email', mail(), cookie)).status).toBe(refused);
      expect((await api('/settings/server/email/test', cookie, 'POST')).status).toBe(refused);
    }
  });

  it('a custom role with settings:server may open them; settings:manage alone may not', async () => {
    const role = await api('/users/roles', owner, 'POST', { name: 'Server ops', permissions: ['settings:manage', 'settings:server'] });
    expect(role.status, role.text).toBeLessThan(300);
    const roleId = (role.data as unknown as { id: string }).id;
    const made = await api('/users', owner, 'POST', { username: 'ops', email: 'ops@example.com', password: 'Password123!', displayName: 'Ops', roleId });
    expect(made.status, made.text).toBeLessThan(300);
    const ops = await login('ops@example.com');
    const res = await api('/settings/server', ops);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('very-secret');
  });

  it('explains every setting and offers no database connection, key or payment setting', async () => {
    const groups = await listServerSettings();
    for (const f of groups.flatMap((g) => g.fields)) expect(f.help.length, f.key).toBeGreaterThan(10);
    expect(groups.flatMap((g) => g.fields).map((f) => f.key).join()).not.toMatch(/DATABASE_(URL|CLIENT|PATH)|SECRET_KEY\b|MARKETPLACE|STRIPE|RAZORPAY|PAYMENT/);
  });

  it('email: sends through the saved server at once and never shows the password', async () => {
    expect((await api('/settings/server/email/test', owner, 'POST')).status).toBe(502); // nothing saved yet
    const saved = await save('email', { ...mail(), SMTP_PASS: PASSWORD });
    expect(saved.status, saved.text).toBe(200);
    expect(field(saved.data, 'SMTP_PASS')).toMatchObject({ value: '', hasValue: true, locked: false });
    expect((await api('/tools/dashboard-stats', owner)).data.emailConfigured).toBe(true);

    const sent = await api('/settings/server/email/test', owner, 'POST');
    expect(sent.status, sent.text).toBe(200);
    expect(lines).toContain('RCPT TO:<owner@example.com>');
    expect(lines).toContain(`AUTH PLAIN ${Buffer.from(`\0mailer\0${PASSWORD}`).toString('base64')}`);

    const stored = JSON.stringify(await (await aiTables(getDatabase())).all('SELECT * FROM mayo_ai_settings'));
    for (const text of [saved.text, (await api('/settings', owner)).text, (await api('/tools/export', owner)).text, stored]) expect(text).not.toContain(PASSWORD);
  });

  it('email: keeps the password for the same account and forgets it for another one', async () => {
    expect(field((await save('email', { ...mail(), SMTP_FROM: 'new@example.com' })).data, 'SMTP_PASS').hasValue).toBe(true);
    expect(field((await save('email', { ...mail(), SMTP_HOST: 'localhost' })).data, 'SMTP_PASS').hasValue).toBe(false);
    // Nothing listens on port 1: plain advice first, the technical words after it.
    await save('email', { ...mail(), SMTP_PORT: 1 });
    const dead = await api('/settings/server/email/test', owner, 'POST');
    expect(dead.status).toBe(502);
    expect(JSON.stringify(dead)).toContain('The mail server did not answer. Check the server name and the port. Details: ');
  });

  it('address: used in links and passkeys without a restart', async () => {
    expect((await save('address', { SITE_URL: 'https://example.com/blog' })).status).toBe(422);
    expect((await save('address', { SITE_URL: 'https://shop.example.com/' })).status).toBe(200);
    expect(await (await fetch(`${baseUrl}/robots.txt`)).text()).toContain('https://shop.example.com/');
    expect(getPasskeyRelyingParty()).toEqual({ origins: ['https://shop.example.com'], rpId: 'shop.example.com' });
  });

  it('security: limits, proxies and allowed websites apply without a restart', async () => {
    expect((await save('security', { TRUST_PROXY: 'everyone' })).status).toBe(422);
    expect((await save('security', { CORS_ORIGIN: '*' })).status).toBe(422);
    expect((await save('security', { SESSION_TTL_DAYS: 0 })).status).toBe(422);
    expect((await save('security', { SEARCH_RATE_LIMIT_MAX: 1, TRUST_PROXY: '1', SESSION_TTL_DAYS: 30 })).status).toBe(200);
    const search = async (ip: string) => (await fetch(`${baseUrl}/api/v1/search?q=x`, { headers: { 'X-Forwarded-For': ip } })).status;
    expect(await search('203.0.113.1')).toBe(200);
    expect(await search('203.0.113.1')).toBe(429);
    expect(await search('203.0.113.2')).toBe(200); // told apart only because the proxy is trusted now
  });

  it('storage: asks for what is missing, stores a test file and keeps backups private', async () => {
    const files = new Map<string, string>();
    const body = async (req: IncomingMessage) => { let text = ''; for await (const part of req) text += String(part); return text; };
    const bucket = createServer((req, res) => {
      void body(req).then((text) => {
        if (req.method === 'PUT') files.set(req.url!, text);
        if (req.method === 'DELETE') files.delete(req.url!);
        res.writeHead(req.method === 'GET' && !files.has(req.url!) ? 404 : 200).end();
      });
    });
    await new Promise<void>((r) => bucket.listen(0, '127.0.0.1', r));
    const s3 = { STORAGE_PROVIDER: 's3', S3_ENDPOINT: `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`, S3_BUCKET: 'media', S3_ACCESS_KEY_ID: 'id' };
    const incomplete = await save('storage', s3);
    expect(incomplete.status).toBe(422);
    expect(incomplete.text).toContain('Secret access key');
    expect((await save('storage', { ...s3, S3_SECRET_ACCESS_KEY: 'very-secret', BACKUP_S3_BUCKET: 'media' })).status).toBe(422);
    const saved = await save('storage', { ...s3, S3_SECRET_ACCESS_KEY: 'very-secret' });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.text).not.toContain('very-secret');
    const tested = await api('/settings/server/storage/test', owner, 'POST');
    expect(tested.status, tested.text).toBe(200);
    expect(files.size).toBe(0); // the test file is gone again
    expect((await save('storage', { STORAGE_PROVIDER: 'local' })).status).toBe(200);
    await new Promise((r) => bucket.close(r));
  });

  it('no GET route returns a saved secret, for any role (SET-ACL-001)', async () => {
    const SECRETS = ['snap-smtp-pass-Z9', 'snap-s3-secret-Z9', 'snap-site-secret-Z9', 'snap-plugin-key-Z9'];
    expect((await save('email', { ...mail(), SMTP_PASS: SECRETS[0] })).status).toBe(200);
    const s3 = { STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'http://127.0.0.1:9', S3_BUCKET: 'media', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: SECRETS[1] };
    expect((await save('storage', s3)).status).toBe(200);
    // Site settings whose keys mark them as secrets (the settings API cannot write arbitrary keys).
    const { db } = getDatabase(join(siteDir, 'data', 'mayo.db'));
    const { siteSettings } = schemaFor(db);
    for (const [key, value] of [['preview_secret', SECRETS[2]], ['plugin_snap_api_key', SECRETS[3]]] as const) {
      await execRun(db.insert(siteSettings).values({ key, value, isPublic: true, updatedAt: new Date().toISOString() }));
    }
    const paths = ['/settings', '/settings/server', '/settings/locales', '/settings/telemetry', '/tools/export', '/tools/dashboard-stats', '/plugins'];
    for (const cookie of [owner, admin, '']) {
      for (const path of paths) {
        const res = await api(path, cookie);
        for (const secret of SECRETS) expect(res.text, `${path} as ${cookie ? 'user' : 'anonymous'}`).not.toContain(secret);
      }
    }
    expect((await save('storage', { STORAGE_PROVIDER: 'local' })).status).toBe(200);
  });

  it('uploads: the server environment wins and locks the field', async () => {
    expect((await save('uploads', { MAX_UPLOAD_SIZE_MB: 25 })).status).toBe(200);
    expect(getEnvConfig().MAX_UPLOAD_SIZE_MB).toBe(25);
    process.env.MAX_UPLOAD_SIZE_MB = '5';
    process.env.SMTP_HOST = 'smtp.server.example';
    await refreshServerSettings(true);
    const groups = await listServerSettings();
    expect(field(groups, 'MAX_UPLOAD_SIZE_MB')).toMatchObject({ value: '5', locked: true });
    expect(field(groups, 'MAX_AUDIO_UPLOAD_SIZE_MB').locked).toBe(false);
    expect(groups.find((g) => g.id === 'email')!.fields.every((f) => f.locked)).toBe(true); // an account is all or nothing
    expect((await save('email', mail())).status).toBe(409);
  });
});
