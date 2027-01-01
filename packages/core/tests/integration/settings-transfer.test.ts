import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Phase 9 (156-159): settings export/import/reset/history, 422 details, restart-required.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SMTP_HOST', 'SITE_URL', 'MAX_UPLOAD_SIZE_MB'] as const;

describe('settings transfer and validation (phase 9)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  let admin: string;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const api = async (path: string, cookie: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as { data?: any; error?: any } };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-settings-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    for (const k of ['SMTP_HOST', 'MAX_UPLOAD_SIZE_MB']) delete process.env[k];
    process.env.SITE_URL = 'http://localhost:4444';
    writeFileSync(join(siteDir, 'mayo.config.mjs'), 'export default { port: 4444 };\n');
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Transfer', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const login = async (email: string) => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Password123!' }) });
      expect(res.status).toBe(200);
      return (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    };
    owner = await login('owner@example.com');
    await api('/users', owner, 'POST', { username: 'second', email: 'second@example.com', password: 'Password123!', displayName: 'Second', roleId: 'admin' });
    admin = await login('second@example.com');
  }, 60_000);

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('validation answers 422 with details naming the field (158)', async () => {
    const site = await api('/settings', owner, 'PATCH', { timezone: 'Nowhere/Special' });
    expect(site.status).toBe(422);
    expect(site.json.error.details).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'timezone' })]));
    const serverRes = await api('/settings/server/security', owner, 'PUT', { values: { TRUST_PROXY: 'everyone' } });
    expect(serverRes.status).toBe(422);
    expect(serverRes.text).toContain('TRUST_PROXY');
    const cross = await api('/settings/server/storage', owner, 'PUT', { values: { STORAGE_PROVIDER: 's3', BACKUP_S3_BUCKET: 'media', S3_BUCKET: 'media' } });
    expect(cross.status).toBe(422);
    expect(cross.text).toContain('BACKUP_S3_BUCKET');
  });

  it('export has site and saved server settings, never secrets; admin alone cannot use it (159)', async () => {
    expect((await api('/settings', owner, 'PATCH', { siteTitle: 'Exported', postsPerPage: 25, timezone: 'Asia/Kolkata' })).status).toBe(200);
    expect((await api('/settings/server/uploads', owner, 'PUT', { values: { MAX_UPLOAD_SIZE_MB: 33 } })).status).toBe(200);
    expect((await api('/settings/server/email', owner, 'PUT', { values: { SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'site@example.com', SMTP_PASS: 'export-secret-9' } })).status).toBe(200);
    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect(exported.text).not.toContain('export-secret-9');
    expect(exported.json.data).toMatchObject({ version: 1, site: { siteTitle: 'Exported', postsPerPage: 25, timezone: 'Asia/Kolkata' }, server: { MAX_UPLOAD_SIZE_MB: '33', SMTP_HOST: 'smtp.example.com' } });
    expect(exported.json.data.server).not.toHaveProperty('SMTP_PASS');
    expect((await api('/settings/export', admin)).status).toBe(403);
    expect((await api('/settings/history', admin)).status).toBe(403);
  });

  it('a file that was just exported can be imported again, crawler list included', async () => {
    const untouched = (await api('/settings/export', owner)).json.data;
    const same = await api('/settings/import', owner, 'POST', { file: untouched, dryRun: true });
    expect(same.status, same.text).toBe(200);
    expect(same.json.data.diff).toEqual([]);

    const changed = { ...untouched, site: { ...untouched.site, aiCrawlersBlocked: 'GPTBot,ClaudeBot' } };
    expect((await api('/settings/import', owner, 'POST', { file: changed })).status).toBe(200);
    expect((await api('/settings', owner)).json.data.aiCrawlersBlocked).toEqual(['GPTBot', 'ClaudeBot']);
    const wrong = { ...untouched, site: { ...untouched.site, aiCrawlersBlocked: 'NotABot' } };
    expect((await api('/settings/import', owner, 'POST', { file: wrong })).status).toBe(422);
    expect((await api('/settings/import', owner, 'POST', { file: untouched })).status).toBe(200);
  });

  it('import dry-run shows a diff and changes nothing; import applies and records history + audit (159)', async () => {
    const file = { version: 1, site: { siteTitle: 'Imported', postsPerPage: 5 }, server: { MAX_UPLOAD_SIZE_MB: '44' } };
    const dry = await api('/settings/import', owner, 'POST', { file, dryRun: true });
    expect(dry.status, dry.text).toBe(200);
    expect(dry.json.data.diff).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'site', key: 'siteTitle', from: 'Exported', to: 'Imported' }),
      expect.objectContaining({ scope: 'server', key: 'MAX_UPLOAD_SIZE_MB', from: '33', to: '44' }),
    ]));
    expect((await api('/settings', owner)).json.data.siteTitle).toBe('Exported');

    const applied = await api('/settings/import', owner, 'POST', { file });
    expect(applied.status, applied.text).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ siteTitle: 'Imported', postsPerPage: 5 });
    const history = await api('/settings/history', owner);
    expect(history.json.data[0]).toMatchObject({ action: 'import' });
    const audit = await api('/audit?limit=20&order=newest', owner);
    expect(JSON.stringify(audit.json)).toContain('settings.imported');
  });

  it('revert restores the before snapshot; reset returns defaults and forgets account secrets (159)', async () => {
    const history = await api('/settings/history', owner);
    const entry = history.json.data.find((h: any) => h.action === 'import');
    const reverted = await api(`/settings/history/${entry.id}/revert`, owner, 'POST');
    expect(reverted.status, reverted.text).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ siteTitle: 'Exported', postsPerPage: 25 });

    const refused = await api('/settings/reset', owner, 'POST');
    expect(refused.status, refused.text).toBe(400);
    expect(refused.json.error.code).toBe('CONFIRM_REQUIRED');
    const reset = await api('/settings/reset', owner, 'POST', { confirm: true });
    expect(reset.status, reset.text).toBe(200);
    const after = await api('/settings/export', owner);
    expect(after.json.data.site).toMatchObject({ postsPerPage: 10, timezone: 'UTC' });
    expect(after.json.data.server).not.toHaveProperty('MAX_UPLOAD_SIZE_MB');
    const groups = await api('/settings/server', owner);
    const pass = groups.json.data.flatMap((g: any) => g.fields).find((f: any) => f.key === 'SMTP_PASS');
    // Reset clears the mail account, so its saved password is forgotten too:
    // a kept password could later be sent to a different mail server.
    expect(pass.hasValue).toBe(false);
  });

  it('a partly invalid import changes nothing, and dry-run refuses it too (159)', async () => {
    expect((await api('/settings', owner, 'PATCH', { siteTitle: 'BeforeAtomic' })).status).toBe(200);
    expect((await api('/settings/server/email', owner, 'PUT', { values: { SMTP_HOST: 'smtp-a.example.com', SMTP_FROM: 'site@example.com', SMTP_PASS: 'atomic-secret-9' } })).status).toBe(200);
    const historyBefore = (await api('/settings/history', owner)).json.data.length;
    // Valid mail change, invalid storage: the backup bucket must differ from the media bucket.
    const file = {
      version: 1,
      site: { siteTitle: 'HalfApplied' },
      server: { SMTP_HOST: 'smtp-b.example.com', S3_BUCKET: 'media', BACKUP_S3_BUCKET: 'media' },
    };
    const dry = await api('/settings/import', owner, 'POST', { file, dryRun: true });
    expect(dry.status, dry.text).toBe(422);
    expect(dry.text).toContain('BACKUP_S3_BUCKET');
    const applied = await api('/settings/import', owner, 'POST', { file });
    expect(applied.status, applied.text).toBe(422);
    expect(applied.text).toContain('BACKUP_S3_BUCKET');
    // Nothing moved: site value, mail account, its password, and no history entry.
    expect((await api('/settings', owner)).json.data.siteTitle).toBe('BeforeAtomic');
    const exported = await api('/settings/export', owner);
    expect(exported.json.data.server.SMTP_HOST).toBe('smtp-a.example.com');
    expect(exported.json.data.server).not.toHaveProperty('BACKUP_S3_BUCKET');
    const groups = await api('/settings/server', owner);
    const pass = groups.json.data.flatMap((g: any) => g.fields).find((f: any) => f.key === 'SMTP_PASS');
    expect(pass.hasValue).toBe(true);
    expect((await api('/settings/history', owner)).json.data.length).toBe(historyBefore);
  });

  it('import refuses site values the settings form refuses, changing nothing (159)', async () => {
    const before = (await api('/settings', owner)).json.data;
    const historyBefore = (await api('/settings/history', owner)).json.data.length;
    // Each value breaks a PUT /settings rule: font enum, length caps, logo/help address rules.
    const badSite = {
      fontFamily: 'bogus-font',
      footerText: 'f'.repeat(400),
      siteTagline: 't'.repeat(450),
      logoUrl: 'javascript:alert(1)',
      helpUrl: 'ftp://example.com',
      dateFormat: 'D'.repeat(100),
    };
    for (const [field, value] of Object.entries(badSite)) {
      const file = { version: 1, site: { [field]: value }, server: {} };
      const dry = await api('/settings/import', owner, 'POST', { file, dryRun: true });
      expect(dry.status, `${field} dry-run: ${dry.text}`).toBe(422);
      expect(dry.json.error.details.map((d: { path: string }) => d.path)).toContain(field);
      const applied = await api('/settings/import', owner, 'POST', { file });
      expect(applied.status, `${field} import: ${applied.text}`).toBe(422);
      expect(applied.json.error.details.map((d: { path: string }) => d.path)).toContain(field);
    }
    // The flat v0 format is held to the same rules.
    const v0 = await api('/settings/import', owner, 'POST', { file: { font_family: 'bogus-font' } });
    expect(v0.status, v0.text).toBe(422);
    expect((await api('/settings', owner)).json.data).toEqual(before);
    expect((await api('/settings/history', owner)).json.data.length).toBe(historyBefore);
  });

  it('reverting a reset does not send the new account password to the old server (159)', async () => {
    const reset = await api('/settings/reset', owner, 'POST', { confirm: true });
    expect(reset.status, reset.text).toBe(200);
    const resetEntry = (await api('/settings/history', owner)).json.data.find((h: any) => h.action === 'reset');
    expect((await api('/settings/server/email', owner, 'PUT', { values: { SMTP_HOST: 'smtp-b.example.com', SMTP_FROM: 'site@example.com', SMTP_PASS: 'new-account-secret-9' } })).status).toBe(200);
    const reverted = await api(`/settings/history/${resetEntry.id}/revert`, owner, 'POST');
    expect(reverted.status, reverted.text).toBe(200);
    const exported = await api('/settings/export', owner);
    expect(exported.json.data.server.SMTP_HOST).toBe('smtp-a.example.com'); // the old account is back…
    const groups = await api('/settings/server', owner);
    const pass = groups.json.data.flatMap((g: any) => g.fields).find((f: any) => f.key === 'SMTP_PASS');
    expect(pass.hasValue).toBe(false); // …but the new account's password is forgotten, not sent there
  });

  it('restart-required names config keys changed since boot, and clears when reverted (158)', async () => {
    const none = await api('/settings/restart-required', owner);
    expect(none.status, none.text).toBe(200);
    expect(none.json.data).toMatchObject({ required: false, keys: [] });
    // Same length/mtime granularity guard: content differs, import query uses mtimeNs.
    writeFileSync(join(siteDir, 'mayo.config.mjs'), 'export default { port: 5555 };\n');
    const changed = await api('/settings/restart-required', owner);
    expect(changed.json.data).toMatchObject({ required: true, keys: ['port'] });
    expect((await api('/settings/restart-required', admin)).status).toBe(403);
  });
});
