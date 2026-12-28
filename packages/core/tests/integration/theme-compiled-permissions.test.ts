import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';

// Task 31: a compiled (astro-ssr) theme is server code. Only a super-admin may upload,
// activate, roll back, download or delete one, and a blocked one needs that super-admin's
// explicit confirmation, written to the audit log.
const RISKY = "import { exec } from 'node:child_process';\nexport const handler = (_req, res) => res.end(typeof exec);";
const CLEAN = 'export const handler = (_req, res) => res.end("ok");';
const WARNING = "export const handler = (_req, res) => res.end(process.env.HOME ?? 'ok');";

function compiledZip(slug: string, version: string, code: string): Buffer {
  const zip = new AdmZip();
  zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug, name: slug, version, type: 'astro-ssr' })));
  zip.addFile('server/entry.mjs', Buffer.from(code));
  return zip.toBuffer();
}
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

describe('compiled theme permissions (task 31)', () => {
  let server: Server;
  let baseUrl: string;
  let site: string;
  const cookies: Record<string, string> = {};
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };

  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.status,
      json: (await res.json().catch(() => ({}))) as {
        data?: { theme?: { slug: string; version: string; security?: { status: string } }; items?: Array<{ slug: string; targetId?: string; details?: { via?: string } }> };
        error?: { code: string };
      },
    };
  };
  const upload = async (who: string, zip: Buffer, confirmSha256?: string) => {
    const form = new FormData();
    if (confirmSha256) form.append('confirmSha256', confirmSha256);
    form.append('file', new Blob([new Uint8Array(zip)], { type: 'application/zip' }), 'theme.zip');
    const res = await fetch(`${baseUrl}/api/v1/themes/upload`, {
      method: 'POST',
      headers: { Cookie: cookies[who] ?? '', Origin: baseUrl },
      body: form,
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as { data?: { theme?: { security?: { status: string } } }; error?: { code: string } } };
  };
  const login = async (who: string, email: string, password: string) => {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email, password }),
    });
    cookies[who] = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    expect(cookies[who], who).toBeTruthy();
  };
  const plant = (slug: string, version: string, code: string, previous = false) => {
    const dir = join(site, 'themes', ...(previous ? ['.previous'] : []), slug);
    mkdirSync(join(dir, 'server'), { recursive: true });
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({ slug, name: slug, version, type: 'astro-ssr' }));
    writeFileSync(join(dir, 'server', 'entry.mjs'), code);
  };
  const riskAuditRows = async (slug: string) => {
    const res = await call('owner', 'GET', '/api/v1/audit?action=theme.risk_confirmed&limit=500');
    expect(res.status).toBe(200);
    return (res.json.data?.items ?? []).filter((i) => i.targetId === slug);
  };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-theme-perms-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetLoginRateLimits();
    resetRateLimiters();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Perms', adminUsername: 'owner', adminEmail: 'owner@p.test', adminPassword: 'Password123' }),
    });
    await login('owner', 'owner@p.test', 'Password123');
    expect(
      (await call('owner', 'POST', '/api/v1/users', { username: 'adm', email: 'adm@p.test', displayName: 'Adm', password: 'Password123!', roleId: 'admin' })).status
    ).toBe(201);
    await login('admin', 'adm@p.test', 'Password123!');
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a non-super-admin cannot upload a clean compiled theme, even confirming its exact hash', async () => {
    const zip = compiledZip('clean-compiled', '1.0.0', CLEAN);
    expect((await upload('admin', zip)).status).toBe(403);
    expect((await upload('admin', zip, sha256(zip))).status).toBe(403);
    const listed = await call('owner', 'GET', '/api/v1/themes');
    expect(listed.json.data?.items?.map((t) => t.slug)).not.toContain('clean-compiled');
    // The super-admin can, with no confirmation needed for a clean scan.
    expect((await upload('owner', zip)).status).toBe(201);
  });

  it('a warning-only compiled theme needs no confirmation from a super-admin, and is still refused for an admin', async () => {
    const zip = compiledZip('warn-compiled', '1.0.0', WARNING);
    expect((await upload('admin', zip)).status).toBe(403);
    const up = await upload('owner', zip);
    expect(up.status).toBe(201);
    expect(up.json.data?.theme?.security?.status).toBe('warning');
  });

  it('download and delete of a compiled theme are super-admin only', async () => {
    expect((await call('admin', 'GET', '/api/v1/themes/clean-compiled/download')).status).toBe(403);
    expect((await call('admin', 'DELETE', '/api/v1/themes/clean-compiled')).status).toBe(403);
    const down = await fetch(`${baseUrl}/api/v1/themes/clean-compiled/download`, { headers: { Cookie: cookies.owner! } });
    expect(down.status).toBe(200);
    expect((await down.arrayBuffer()).byteLength).toBeGreaterThan(0);
    // Still installed after the admin's refused delete.
    const listed = await call('owner', 'GET', '/api/v1/themes');
    expect(listed.json.data?.items?.map((t) => t.slug)).toContain('clean-compiled');
  });

  it('an admin can still download and delete a plain template theme', async () => {
    const zip = new AdmZip();
    zip.addFile('theme.json', Buffer.from(JSON.stringify({ slug: 'plain-template', name: 'Plain', version: '1.0.0', type: 'template' })));
    zip.addFile('index.html', Buffer.from('<!doctype html><html><body>{{content}}</body></html>'));
    expect((await upload('admin', zip.toBuffer())).status).toBe(201);
    expect((await call('admin', 'GET', '/api/v1/themes/plain-template/download')).status).toBe(200);
    expect((await call('admin', 'DELETE', '/api/v1/themes/plain-template')).status).toBe(200);
  });

  it('a planted blocked compiled theme: admin cannot activate it, super-admin must confirm, and the confirmation is audited', async () => {
    plant('blocked-compiled', '1.0.0', RISKY);
    expect((await call('admin', 'POST', '/api/v1/themes/blocked-compiled/activate', { confirmRisk: true })).status).toBe(403);
    const refused = await call('owner', 'POST', '/api/v1/themes/blocked-compiled/activate', {});
    expect(refused.status).toBe(409);
    expect(refused.json.error?.code).toBe('THEME_NEEDS_CONFIRMATION');
    expect(await riskAuditRows('blocked-compiled')).toHaveLength(0);

    const ok = await call('owner', 'POST', '/api/v1/themes/blocked-compiled/activate', { confirmRisk: true });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(await riskAuditRows('blocked-compiled')).toHaveLength(1);
    // Back to the built-in theme so nothing else in this file is served by planted code.
    expect((await call('owner', 'POST', '/api/v1/themes/default/activate', {})).status).toBe(200);
  });

  it('rollback of a compiled theme is super-admin only, and restoring a blocked copy needs confirmation', async () => {
    expect((await upload('owner', compiledZip('rollback-compiled', '2.0.0', CLEAN))).status).toBe(201);
    plant('rollback-compiled', '1.0.0', RISKY, true);

    expect((await call('admin', 'POST', '/api/v1/themes/rollback-compiled/rollback', { confirmRisk: true })).status).toBe(403);
    const refused = await call('owner', 'POST', '/api/v1/themes/rollback-compiled/rollback', {});
    expect(refused.status).toBe(409);
    expect(refused.json.error?.code).toBe('THEME_NEEDS_CONFIRMATION');

    const ok = await call('owner', 'POST', '/api/v1/themes/rollback-compiled/rollback', { confirmRisk: true });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.data?.theme?.version).toBe('1.0.0');
    const rows = await riskAuditRows('rollback-compiled');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.details?.via).toBe('rollback');

    // Forward again to the clean version needs no confirmation.
    const fwd = await call('owner', 'POST', '/api/v1/themes/rollback-compiled/rollback', {});
    expect(fwd.status).toBe(200);
    expect(fwd.json.data?.theme?.version).toBe('2.0.0');
  });
});
