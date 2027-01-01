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
import { resetLoginRateLimits } from '../../src/server/routes/auth.js';
import { enqueueJob, registerJobHandler, clearJobHandlers } from '../../src/server/services/jobs/job-queue.js';
import { appendAudit } from '../../src/server/services/audit/audit-log-service.js';
import { runCli } from '../../src/server/cli.js';

// Round 10 settings/ops7: maintenance schedule, jobs pause/failures/recurring,
// audit-retention setting + preview/run, diagnostics bundle, history diff.
const KEYS = ['MAYO_SITE_DIR', 'DATABASE_PATH', 'MAYO_SECRET_KEY', 'SITE_URL', 'AUDIT_RETENTION_DAYS'] as const;

describe('core r10 settings/ops7 (integration)', () => {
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
    let json: { data?: Record<string, never>; error?: unknown } = {};
    try { json = JSON.parse(text); } catch { /* text download */ }
    return { status: res.status, text, json, headers: res.headers };
  };

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-r10-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'k'.repeat(40);
    process.env.SITE_URL = 'http://localhost:4444';
    delete process.env.AUDIT_RETENTION_DAYS;
    loadEnvConfig(true);
    resetLoginRateLimits();
    server = createServer(await createApp({ logger: pino({ level: 'silent' }) }));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ siteTitle: 'Ops7', adminUsername: 'owner', adminEmail: 'owner@example.com', adminPassword: 'Password123!' }),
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

  it('maintenance schedule + jobs pause/failures/recurring, with auth and validation', async () => {
    const starts = new Date(Date.now() + 3600_000).toISOString();
    const ends = new Date(Date.now() + 2 * 3600_000).toISOString();
    expect((await api('/tools/maintenance/schedule', null, 'PUT', { startsAt: starts, endsAt: ends })).status).toBe(401);
    const bad = await api('/tools/maintenance/schedule', owner, 'PUT', { startsAt: ends, endsAt: starts });
    expect(bad.status).toBe(422);
    const ok = await api('/tools/maintenance/schedule', owner, 'PUT', { startsAt: starts, endsAt: ends, message: 'Planned' });
    expect(ok.status).toBe(200);
    expect(ok.json.data.scheduled).toMatchObject({ message: 'Planned', activeNow: false });
    expect(ok.json.data.active).toBe(false);
    const cleared = await api('/tools/maintenance/schedule', owner, 'DELETE');
    expect(cleared.json.data.scheduled).toBeNull();

    // The switch: what the Tools card reads back, with the end time it asked for.
    const on = await api('/tools/maintenance', owner, 'PUT', { enabled: true, message: 'Soon', durationMinutes: 30 });
    expect(on.json.data).toMatchObject({ active: true, manual: true });
    expect(on.json.data.endsAt).toBeGreaterThan(Date.now() + 29 * 60_000);
    expect(on.json.data.endsAt).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect((await api('/tools/maintenance', owner, 'PUT', { enabled: true, durationMinutes: 0 })).status).toBe(400);
    expect((await api('/tools/maintenance', owner, 'PUT', { enabled: true, durationMinutes: 20_000 })).status).toBe(400);
    expect((await api('/tools/maintenance', owner, 'PUT', { enabled: false })).json.data).toMatchObject({ active: false, manual: false });

    // Pause stops the automatic drain; an explicit run-now still works.
    const { db } = getDatabase(process.env.DATABASE_PATH!);
    let ran = 0;
    registerJobHandler('r10:probe', () => { ran += 1; });
    try {
      await enqueueJob(db, { type: 'r10:probe' });
      const paused = await api('/tools/jobs/pause', owner, 'POST', { paused: true, reason: 'checking' });
      expect(paused.json.data).toMatchObject({ paused: true, reason: 'checking' });
      const stats = await api('/tools/jobs/stats', owner);
      expect(stats.json.data.stats.paused).toBe(true);
      const { drainJobQueue } = await import('../../src/server/services/jobs/job-queue.js');
      expect(await drainJobQueue(db, 20, { respectPause: true })).toBe(0);
      expect(ran).toBe(0);
      const manual = await api('/tools/jobs/process', owner, 'POST', {});
      expect(manual.json.data.processed).toBeGreaterThanOrEqual(1);
      expect(ran).toBe(1);
      expect((await api('/tools/jobs/pause', owner, 'POST', { paused: 'yes' })).status).toBe(422);
      expect((await api('/tools/jobs/pause', owner, 'POST', { paused: false })).json.data.paused).toBe(false);
    } finally {
      clearJobHandlers();
    }

    const failures = await api('/tools/jobs/failures?days=7', owner);
    expect(failures.status).toBe(200);
    expect(Array.isArray(failures.json.data.items)).toBe(true);
    expect((await api('/tools/jobs/failures?days=999', owner)).status).toBe(422);
    const recurring = await api('/tools/jobs/recurring', owner);
    expect(recurring.status).toBe(200);
    expect((recurring.json.data.items as Array<{ type: string }>).map((i) => i.type)).toContain('post:publish-due');
    expect(recurring.json.data.items[0]).toHaveProperty('overdue');
  });

  it('audit retention setting, preview/run, diagnostics bundle, history diff', async () => {
    const settings = await api('/settings', owner);
    expect(settings.json.data.auditRetentionDays).toBe(365);
    expect((await api('/settings', null)).json.data.auditRetentionDays).toBe(365);
    expect((await api('/settings', owner, 'PATCH', { auditRetentionDays: 45 })).status).toBe(422);
    expect((await api('/settings', owner, 'PATCH', { auditRetentionDays: 90 })).status).toBe(200);
    expect((await api('/settings', owner)).json.data.auditRetentionDays).toBe(90);
    // Signed-out readers never see the saved value.
    expect((await api('/settings', null)).json.data.auditRetentionDays).toBe(365);

    const { db } = getDatabase(process.env.DATABASE_PATH!);
    await appendAudit(db, {
      actorId: null, action: 'r10.old', targetType: 'site', targetId: null,
      at: new Date(Date.now() - 200 * 86_400_000).toISOString(),
    });
    const preview = await api('/tools/audit-retention', owner);
    expect(preview.status).toBe(200);
    expect(preview.json.data).toMatchObject({ days: 90, source: 'setting' });
    expect(preview.json.data.expired).toBeGreaterThanOrEqual(1);
    const run = await api('/tools/audit-retention/run', owner, 'POST', {});
    expect(run.status).toBe(200);
    expect(run.json.data.purged).toBeGreaterThanOrEqual(1);
    expect((await api('/tools/audit-retention', owner)).json.data.expired).toBe(0);

    const bundle = await api('/tools/diagnostics/bundle', owner);
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get('content-type')).toContain('text/plain');
    expect(bundle.text).toContain('jobs:');
    expect(bundle.text).not.toContain(siteDir);
    expect(bundle.text).not.toContain('k'.repeat(40));
    expect((await api('/tools/diagnostics/bundle', null)).status).toBe(401);

    // History diff: reset creates an entry; diff shows what revert would change.
    await api('/settings', owner, 'PATCH', { siteTitle: 'Changed Title' });
    const reset = await api('/settings/reset', owner, 'POST', { confirm: true });
    expect(reset.status).toBe(200);
    const history = await api('/settings/history', owner);
    const entry = history.json.data[0];
    const diff = await api(`/settings/history/${entry.id}/diff`, owner);
    expect(diff.status).toBe(200);
    expect(diff.json.data.id).toBe(entry.id);
    expect(Array.isArray(diff.json.data.revertWouldChange)).toBe(true);
    expect((diff.json.data.revertWouldChange as Array<{ key: string }>).some((d) => d.key === 'siteTitle')).toBe(true);
    expect((await api('/settings/history/nope/diff', owner)).status).toBe(404);
  });

  it('CLI: maintenance:schedule, jobs:pause, audit:retention agree with the API', async () => {
    const opts = { baseDir: siteDir, dbPath: process.env.DATABASE_PATH! };
    const starts = new Date(Date.now() + 3600_000).toISOString();
    const ends = new Date(Date.now() + 2 * 3600_000).toISOString();
    const scheduled = JSON.parse(await runCli(['maintenance:schedule', starts, ends, '--json'], opts));
    expect(scheduled.scheduled.startsAt).toBe(starts);
    expect(JSON.parse(await runCli(['maintenance:schedule', '--clear', '--json'], opts)).scheduled).toBeNull();
    expect(JSON.parse(await runCli(['jobs:pause', '--json'], opts)).paused).toBe(true);
    expect(JSON.parse(await runCli(['jobs:resume', '--json'], opts)).paused).toBe(false);
    const retention = JSON.parse(await runCli(['audit:retention', '--json'], opts));
    expect(retention.days).toBe(365); // reset above put the setting back to the default
    const failures = JSON.parse(await runCli(['jobs:failures', '--json'], opts));
    expect(Array.isArray(failures.items)).toBe(true);
  });
});
