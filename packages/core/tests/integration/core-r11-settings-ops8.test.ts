import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { backgroundJobs } from '../../src/server/db/schema.js';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';

// Round 11 settings/ops8: cron/worker heartbeat, job-history retention +
// backup-age alert settings, maintenance address allowlist.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'CRON_SECRET'] as const;

describe('core r11 settings/ops8 (integration)', () => {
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
    let json: { data?: Record<string, never>; error?: { message?: string } } = {};
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, text, json };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r11-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    delete process.env.CRON_SECRET;
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops8', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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
    await new Promise((r) => server.close(r));
    closeDatabase();
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    loadEnvConfig(true);
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('settings: defaults, saved values hidden from signed-out reads, bad choices refused', async () => {
    const anon = await api('/settings', null);
    expect(anon.json.data).toMatchObject({ jobHistoryRetentionDays: 7, backupAgeAlertDays: 7, trashRetentionDays: 30, webhookAutoDisableAfter: 10, aiMonthlyBudgetTokens: 0 });
    expect((await api('/settings', owner, 'PATCH', { jobHistoryRetentionDays: 30, backupAgeAlertDays: 3 })).status).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ jobHistoryRetentionDays: 30, backupAgeAlertDays: 3 });
    // Signed-out reads still see the defaults, never the saved ops choices.
    expect((await api('/settings', null)).json.data).toMatchObject({ jobHistoryRetentionDays: 7, backupAgeAlertDays: 7 });
    expect((await api('/settings', owner, 'PATCH', { jobHistoryRetentionDays: 45 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { backupAgeAlertDays: 2 })).status).toBe(422);
    expect((await api('/settings', null, 'PATCH', { jobHistoryRetentionDays: 7 })).status).toBe(401);
  });

  it('cron heartbeat + job history preview/run + CLI agree', async () => {
    expect((await api('/tools/cron', null)).status).toBe(401);
    const beforeRun = await api('/tools/cron', owner);
    expect(beforeRun.json.data).toMatchObject({ secretConfigured: false });
    // Running waiting jobs by hand goes through the drain, not the worker cycle;
    // the cron address is the heartbeat source on scheduler hosts.
    const { runCronCycle } = await import('../../src/server/services/jobs/cron-endpoint.js');
    await runCronCycle(getDatabase(process.env.DATABASE_PATH).db);
    const after = await api('/tools/cron', owner);
    expect(after.json.data).toMatchObject({ cron: { status: 'fresh', ok: true } });

    // One finished job 40 days ago: past the saved 30-day choice.
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const { db } = getDatabase(process.env.DATABASE_PATH);
    await execRun(db.insert(backgroundJobs).values({
      id: 'r11-old-completed', type: 'test:old', payloadJson: '{}', status: 'completed',
      runAt: old, completedAt: old, createdAt: old, updatedAt: old,
    }));
    const preview = await api('/tools/jobs/history-retention', owner);
    expect(preview.json.data).toMatchObject({ retentionDays: 30, expiredCompleted: 1 });
    expect((await api('/tools/jobs/history-retention/run', null, 'POST')).status).toBe(401);
    const ran = await api('/tools/jobs/history-retention/run', owner, 'POST');
    expect(ran.json.data).toMatchObject({ retentionDays: 30, purged: 1 });
    expect((await api('/tools/jobs/history-retention', owner)).json.data).toMatchObject({ expiredCompleted: 0 });

    const cliCron = JSON.parse(await runCli(['cron:status', '--json'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }));
    expect(cliCron.cron.status).toBe('fresh');
    const cliHistory = JSON.parse(await runCli(['jobs:history', '--json'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }));
    expect(cliHistory.retentionDays).toBe(30);
    await expect(runCli(['jobs:history', '--run'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH, isTTY: false })).rejects.toThrow(/--yes/);
  });

  it('maintenance allowlist: everyone-range refused, listed address sees the site', async () => {
    expect((await api('/tools/maintenance', owner, 'PUT', { enabled: true, allowedIps: ['0.0.0.0/0'] })).status).toBe(422);
    expect((await api('/tools/maintenance', owner, 'PUT', { enabled: true, allowedIps: ['junk'] })).status).toBe(422);
    const on = await api('/tools/maintenance', owner, 'PUT', { enabled: true, message: 'Back soon' });
    expect(on.json.data).toMatchObject({ active: true, allowedIps: [] });
    expect((await fetch(`${baseUrl}/`)).status).toBe(503);

    const listed = await api('/tools/maintenance', owner, 'PUT', { enabled: true, message: 'Back soon', allowedIps: ['127.0.0.1'] });
    expect(listed.json.data).toMatchObject({ active: true, allowedIps: ['127.0.0.1'] });
    expect((await fetch(`${baseUrl}/`)).status).not.toBe(503);

    const cliList = await runCli(['maintenance:allow'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect(cliList).toContain('127.0.0.1');
    await runCli(['maintenance:allow', '--clear'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    // The middleware caches the flag for a second.
    await new Promise((r) => setTimeout(r, 1100));
    expect((await fetch(`${baseUrl}/`)).status).toBe(503);

    const off = await api('/tools/maintenance', owner, 'PUT', { enabled: false });
    expect(off.json.data).toMatchObject({ active: false, allowedIps: [] });
    await expect(runCli(['maintenance:allow', '127.0.0.1'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }))
      .rejects.toThrow(/not switched on/);
  });
});
