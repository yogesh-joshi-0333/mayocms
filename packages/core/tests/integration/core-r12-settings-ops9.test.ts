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
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { backgroundJobs } from '../../src/server/db/schema.js';
import { eq } from 'drizzle-orm';
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { runCli } from '../../src/server/cli.js';
import { drainJobQueue, registerJobHandler } from '../../src/server/services/jobs/job-queue.js';

// Round 12 settings/ops9: per-type job pause + worker concurrency /
// stale-job threshold settings.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL'] as const;

describe('core r12 settings/ops9 (integration)', () => {
  let server: Server;
  let baseUrl: string;
  let siteDir: string;
  let owner: string;
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  const ran: string[] = [];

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

  const seedJob = async (id: string, type: string) => {
    const { db } = getDatabase(process.env.DATABASE_PATH);
    const now = new Date().toISOString();
    await execRun(db.insert(backgroundJobs).values({
      id, type, payloadJson: '{}', status: 'pending', runAt: now, createdAt: now, updatedAt: now,
    }));
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r12-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops9', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
    });
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.com', password: 'Password123!' }),
    });
    expect(res.status).toBe(200);
    owner = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    registerJobHandler('r12:held', async () => { ran.push('held'); });
    registerJobHandler('r12:free', async () => { ran.push('free'); });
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
    expect(anon.json.data).toMatchObject({ jobWorkerConcurrency: 1, jobStaleMinutes: 15, trashRetentionDays: 30, webhookAutoDisableAfter: 10 });
    expect((await api('/settings', owner, 'PATCH', { jobWorkerConcurrency: 4, jobStaleMinutes: 30 })).status).toBe(200);
    expect((await api('/settings', owner)).json.data).toMatchObject({ jobWorkerConcurrency: 4, jobStaleMinutes: 30 });
    expect((await api('/settings', null)).json.data).toMatchObject({ jobWorkerConcurrency: 1, jobStaleMinutes: 15 });
    expect((await api('/settings', owner, 'PATCH', { jobWorkerConcurrency: 9 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { jobWorkerConcurrency: 0 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { jobStaleMinutes: 7 })).status).toBe(422);
    expect((await api('/settings', null, 'PATCH', { jobWorkerConcurrency: 2 })).status).toBe(401);
  });

  it('per-type pause holds automatic drain only; manual run and resume release it', async () => {
    expect((await api('/tools/jobs/paused-types', null)).status).toBe(401);
    expect((await api('/tools/jobs/paused-types', owner, 'POST', { type: 'bad type!' })).status).toBe(422);
    const paused = await api('/tools/jobs/paused-types', owner, 'POST', { type: 'r12:held', reason: 'receiver down' });
    expect(paused.status).toBe(200);
    expect(paused.json.data).toMatchObject({ types: [{ type: 'r12:held', reason: 'receiver down' }] });

    await seedJob('r12-held-1', 'r12:held');
    await seedJob('r12-free-1', 'r12:free');
    const { db } = getDatabase(process.env.DATABASE_PATH);
    // Automatic drain (worker/cron) skips the paused type, runs the rest.
    await drainJobQueue(db, 20, { respectTypePause: true });
    expect(ran).toEqual(['free']);
    const held = await execAll(db.select().from(backgroundJobs).where(eq(backgroundJobs.id, 'r12-held-1')));
    expect(held[0]!.status).toBe('pending');

    // CLI agrees, and can resume.
    const cliList = JSON.parse(await runCli(['jobs:paused-types', '--json'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH }));
    expect(cliList.types.map((t: { type: string }) => t.type)).toEqual(['r12:held']);
    await runCli(['jobs:resume-type', 'r12:held'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect((await api('/tools/jobs/paused-types', owner)).json.data).toMatchObject({ types: [] });

    // Pause again via CLI; the admin "run waiting jobs now" path still runs it by hand.
    await runCli(['jobs:pause-type', 'r12:held', '--reason', 'again'], { baseDir: siteDir, dbPath: process.env.DATABASE_PATH });
    expect((await api('/tools/jobs/process', owner, 'POST')).status).toBe(200);
    expect(ran).toEqual(['free', 'held']);

    const resumed = await api(`/tools/jobs/paused-types/${encodeURIComponent('r12:held')}`, owner, 'DELETE');
    expect(resumed.status).toBe(200);
    expect(resumed.json.data).toMatchObject({ resumed: true, types: [] });
    const again = await api(`/tools/jobs/paused-types/${encodeURIComponent('r12:held')}`, owner, 'DELETE');
    expect(again.json.data).toMatchObject({ resumed: false });
  });
});
