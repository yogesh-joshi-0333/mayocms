import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { AUDIT_RULES } from '../../src/server/middleware/audit-actions.js';
import { listAudit, verifyAuditLog } from '../../src/server/services/audit/audit-log-service.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { AUDIT_ACTIONS, auditAction, auditDetails, deviceName } from '../../src/admin/readable.js';

// The tests use example.com as a public host. Answer it locally, so the suite does not depend on
// the DNS of the machine it runs on (some networks map public names into reserved ranges).
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = (async (host: string, ...rest: unknown[]) =>
    host === 'example.com'
      ? [{ address: '93.184.216.34', family: 4 }]
      : (actual.lookup as (...a: unknown[]) => Promise<unknown>)(host, ...rest)) as unknown as typeof actual.lookup;
  return { ...actual, default: { ...actual, lookup }, lookup };
});

describe('the table of audited actions', () => {
  it('has only addresses that exist, and plain words for each action', () => {
    const doc = JSON.parse(readFileSync(new URL('../../openapi/openapi.json', import.meta.url), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
    const routes = Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((m) => `${m.toUpperCase()} ${path.replace(/^\/(api\/v1|wp-json)/, '').replace(/\{[^}]+\}/g, 'x')}`)
    );
    // The compatibility API is not part of the description.
    const gone = AUDIT_RULES.filter(([, re]) => !re.source.startsWith('^\\/wp\\/')).filter(([method, re]) => !routes.some((r) => r.startsWith(`${method} `) && re.test(r.slice(method.length + 1))));
    expect(gone.map(([method, re]) => `${method} ${re.source}`)).toEqual([]);
    expect(AUDIT_RULES.map((r) => r[2]).filter((a) => !AUDIT_ACTIONS[a])).toEqual([]);
  });

  it('reads as plain words', () => {
    expect(auditAction('content.bulk.trash')).toBe('Bulk action: trash');
    expect(auditDetails({ reason: 'AUTH_INVALID_CREDENTIALS', ip: '10.0.0.1' })).toBe('wrong email or password; from address 10.0.0.1');
    expect(auditDetails({ from: 'author', to: 'editor' })).toBe('from author to editor');
    expect(auditDetails({ keys: ['site_tagline'] })).toBe('fields: site tagline');
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0')).toBe('Edge on Windows');
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1 Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone');
    expect(deviceName('curl/8.9')).toBe('curl/8.9');
  });
});

describe('sensitive actions and a restore', () => {
  let server: Server;
  let base: string;
  let dir: string;
  let headers: Record<string, string>;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase().db as never;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text;
  };
  const actions = async () => (await listAudit(db(), { limit: 100 })).map((e) => e.action);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-audit-table-'));
    process.env.MAYO_SITE_DIR = dir;
    process.env.DATABASE_PATH = join(dir, 'data', 'mayo.db');
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    headers = { 'Content-Type': 'application/json' };
    await call('POST', '/setup/install', { siteTitle: 'Audit', adminUsername: 'boss', adminEmail: 'boss@test.local', adminPassword: 'Password123', databaseType: 'sqlite' });
    const login = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email: 'boss@test.local', password: 'Password123' }) });
    headers.Cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  });

  afterAll(async () => {
    closeDatabase();
    await new Promise((resolve) => server.close(resolve));
    if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('keeps names, never values, and leaves out what failed', async () => {
    const before = (await actions()).length;
    await call('POST', '/webhooks', { name: 'Notify', url: 'https://example.com/hook-SECRETPART', events: ['content.published'] });
    await call('POST', '/auth/app-passwords', { name: 'Phone', password: 'Password123' });
    expect((await fetch(`${base}/api/v1/webhooks`, { method: 'POST', headers, body: '{}' })).status).toBe(400);
    const entries = (await listAudit(db(), { limit: 100 })).slice(before);
    expect(entries.map((e) => [e.action, e.targetId])).toEqual([['webhook.created', 'Notify'], ['app_password.created', 'Phone']]);
    expect(JSON.stringify(entries)).not.toMatch(/SECRETPART|Password123/);
  });

  it('a restore leaves an entry and keeps what happened after the backup', async () => {
    const made = JSON.parse(await call('POST', '/tools/backups', {})) as { data: { backup?: { fileName: string }; fileName?: string } };
    const fileName = made.data.backup?.fileName ?? made.data.fileName!;
    await call('PATCH', '/settings', { siteTagline: 'After the backup' });
    const before = await actions();
    await call('POST', `/tools/backups/${fileName}/restore?dryRun=true`, {});
    expect(await actions()).toEqual(before);
    await call('POST', `/tools/backups/${fileName}/restore`, {});
    expect(await actions()).toEqual([...before, 'backup.restored']);
    expect((await listAudit(db(), { newest: true, limit: 1 }))[0]).toMatchObject({ targetId: fileName, actorId: expect.any(String) });
    expect(await verifyAuditLog(db())).toMatchObject({ ok: true });
  });
  it('records a publish and an unpublish, with the post and its type', async () => {
    const made = JSON.parse(await call('POST', '/content/post', { title: 'Audit post', slug: 'audit-post', status: 'draft', contentBlocks: [] })) as { data: { post: { id: string } } };
    const id = made.data.post.id;
    const before = await actions();
    await call('PATCH', `/content/post/${id}`, { title: 'Audit post 2' });
    expect(await actions()).toEqual(before);
    await call('PATCH', `/content/post/${id}`, { status: 'published' });
    await call('PATCH', `/content/post/${id}`, { status: 'draft' });
    expect(await actions()).toEqual([...before, 'content.published', 'content.unpublished']);
    expect((await listAudit(db(), { newest: true, limit: 1 }))[0]).toMatchObject({ targetType: 'post', targetId: id });
  });
});
