import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import sharp from 'sharp';
import { createApp } from '../../src/server/app.js';
import { getEnvConfig, loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';

// Round 21 settings/ops18: requiring an antivirus scan for uploads as a
// server setting, applied at once, plus switch gauges in metrics.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'MEDIA_REQUIRE_AV', 'AV_SCANNER_PATH'] as const;

interface Group { id: string; fields: Array<{ key: string; value: string; locked: boolean }> }

describe('core r21 settings/ops18 (integration)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  const api = async (path: string, cookie: string | null, method = 'GET', body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: { data?: never } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, data: json.data as never };
  };
  const field = (groups: Group[], key: string) => groups.flatMap((g) => g.fields).find((f) => f.key === key)!;
  const saveUploads = (requireAv: string, cookie: string | null = owner) =>
    api('/settings/server/uploads', cookie, 'PUT', { values: { MAX_UPLOAD_SIZE_MB: '10', MAX_AUDIO_UPLOAD_SIZE_MB: '10', MEDIA_REQUIRE_AV: requireAv } });
  const uploadPng = async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'pic.png');
    const res = await fetch(`${baseUrl}/api/v1/media/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: owner }, body: form });
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r21-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    delete process.env.MEDIA_REQUIRE_AV;
    delete process.env.AV_SCANNER_PATH;
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops18', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
  }, 60_000);

  afterAll(async () => {
    await saveUploads('false').catch(() => undefined);
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('shows off by default, saves, applies at once and exports; bad values change nothing', async () => {
    expect((await api('/settings/server', null)).status).toBe(401);
    expect((await saveUploads('true', null)).status).toBe(401);
    const listed = await api('/settings/server', owner);
    expect(listed.status).toBe(200);
    expect(field(listed.data as unknown as Group[], 'MEDIA_REQUIRE_AV')).toMatchObject({ value: 'false', locked: false });

    expect((await saveUploads('true')).status).toBe(200);
    expect(getEnvConfig().MEDIA_REQUIRE_AV).toBe('true');
    const exported = await api('/settings/export', owner);
    expect(exported.status).toBe(200);
    expect((exported.data as unknown as { server: Record<string, string> }).server.MEDIA_REQUIRE_AV).toBe('true');

    expect((await saveUploads('yes')).status).toBe(422);
    expect(getEnvConfig().MEDIA_REQUIRE_AV).toBe('true');
  });

  it.skipIf(process.platform === 'win32')('a saved requirement refuses uploads when the scanner fails, and turning it off lets them in', async () => {
    const scanner = join(siteDir, 'broken-av.sh');
    writeFileSync(scanner, '#!/bin/sh\nexit 2\n');
    chmodSync(scanner, 0o755);
    process.env.AV_SCANNER_PATH = scanner;
    try {
      const refused = await uploadPng();
      expect(refused.status).toBe(503);
      expect(refused.body.error?.code).toBe('AV_UNAVAILABLE');
      expect((await saveUploads('false')).status).toBe(200);
      expect(getEnvConfig().MEDIA_REQUIRE_AV).toBe('false');
      expect((await uploadPng()).status).toBe(201);
    } finally {
      delete process.env.AV_SCANNER_PATH;
    }
  });

  it('metrics carry the upload and AI switch gauges', async () => {
    expect((await saveUploads('false')).status).toBe(200);
    const text = await renderMetrics(getDatabase().db, '0.1.0');
    expect(text).toContain('mayo_media_require_av 0');
    expect(text).toMatch(/mayo_antivirus_scanner_available [01]/);
    expect(text).toContain('mayo_pdf_active_content_allowed 0');
    expect(text).toContain('mayo_ai_private_urls_allowed 0');
    expect(text).toContain('mayo_database_up 1');
  });
});
