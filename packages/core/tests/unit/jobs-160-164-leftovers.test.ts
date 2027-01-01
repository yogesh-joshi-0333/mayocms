import { afterEach, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { execRun } from '../../src/server/db/async-adapter.js';
import { backgroundJobs, roles, users } from '../../src/server/db/schema.js';
import {
  clearJobHandlers,
  clearQueueConcurrency,
  drainJobQueue,
  enqueueJob,
  notifyDeadJob,
  processNextJob,
  redactPayload,
  registerJobHandler,
  resetDeadJobNotices,
  setQueueConcurrency,
} from '../../src/server/services/jobs/job-queue.js';
import { renderMetrics } from '../../src/server/services/system/metrics.js';
import { buildDiagnosticsBundle, scrubLine, scrubText } from '../../src/server/services/system/diagnostics.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

afterEach(() => {
  clearQueueConcurrency();
  clearJobHandlers();
  resetDeadJobNotices();
});

describe('jobs leftovers 160/161/163/164', () => {
  it('160: a registered per-queue cap holds in a mixed-queue drain, other queues still run', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const inFlight = new Map<string, number>();
      const maxInFlight = new Map<string, number>();
      registerJobHandler('left:work', async (payload) => {
        const queue = (payload as { queue: string }).queue;
        const now = (inFlight.get(queue) ?? 0) + 1;
        inFlight.set(queue, now);
        maxInFlight.set(queue, Math.max(maxInFlight.get(queue) ?? 0, now));
        await sleep(40);
        inFlight.set(queue, now - 1);
      });
      setQueueConcurrency('capped', 1);
      for (let i = 0; i < 4; i += 1) await enqueueJob(db, { type: 'left:work', queue: 'capped', payload: { queue: 'capped', i } });
      for (let i = 0; i < 2; i += 1) await enqueueJob(db, { type: 'left:work', queue: 'free', payload: { queue: 'free', i } });
      // One drain may stop early when only capped work is left; the worker's
      // next cycle picks the rest up. Cap must hold across all of them.
      let processed = 0;
      for (let cycle = 0; cycle < 6 && processed < 6; cycle += 1) {
        processed += await drainJobQueue(db, 20, { concurrency: 4 });
      }
      expect(processed).toBe(6);
      expect(maxInFlight.get('capped')).toBe(1);
      expect(maxInFlight.get('free')).toBeGreaterThan(1);
    } finally {
      close();
    }
  });

  it('160: equal priority and run time claims in enqueue order', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const order: number[] = [];
      registerJobHandler('left:fifo', (payload) => { order.push((payload as { i: number }).i); });
      const runAt = new Date(Date.now() - 1000).toISOString();
      for (let i = 0; i < 5; i += 1) await enqueueJob(db, { type: 'left:fifo', runAt, payload: { i } });
      for (let i = 0; i < 5; i += 1) await processNextJob(db, new Date().toISOString(), { types: ['left:fifo'] });
      expect(order).toEqual([0, 1, 2, 3, 4]);
    } finally {
      close();
    }
  });

  it('161: inspector redacts code/key style names and provider key shapes', () => {
    const out = redactPayload({
      signingKey: 'v1', encryptionKey: 'v2', mfaCode: '112233', totp: '445566',
      twoFactorCode: '778899', authCode: 'a1', recoveryCode: 'r1', backupCode: 'b1',
      verification_code: '998877', securityCode: '123', accessCode: 'a2',
      magicLink: 'https://example.com/login/abc', sentryDsn: 'https://pub@example.com/1',
      statusCode: 200, countryCode: 'IN', title: 'Hello',
      note: `stripe ${'sk'}_live_${'A'.repeat(24)} and ${'whsec'}_${'C'.repeat(24)}`,
      cb: 'https://example.com/cb?code=abc123&otp=123456&ok=1',
    }) as Record<string, unknown>;
    for (const key of ['signingKey', 'encryptionKey', 'mfaCode', 'totp', 'twoFactorCode', 'authCode', 'recoveryCode', 'backupCode', 'verification_code', 'securityCode', 'accessCode', 'magicLink', 'sentryDsn']) {
      expect(out[key], key).toBe('[redacted]');
    }
    expect(out.statusCode).toBe(200);
    expect(out.countryCode).toBe('IN');
    expect(out.title).toBe('Hello');
    expect(String(out.note)).not.toContain('sk_live_');
    expect(String(out.note)).not.toContain('whsec_');
    expect(String(out.cb)).not.toContain('abc123');
    expect(String(out.cb)).not.toContain('123456');
    expect(String(out.cb)).toContain('ok=1');
  });

  it('161: two dead jobs of one type at once send one notice, not two', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = new Date().toISOString();
      await execRun(db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: '', isSystem: true } as never));
      await execRun(db.insert(users).values({
        id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'A',
        roleId: 'super-admin', status: 'active', createdAt: now, updatedAt: now,
      } as never));
      const results = await Promise.all([
        notifyDeadJob(db, 'left:dead', 3, 'boom'),
        notifyDeadJob(db, 'left:dead', 3, 'boom'),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      close();
    }
  });

  it('163: metrics carry per-queue counts (bounded) and stuck-running jobs', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const now = Date.now();
      const iso = new Date(now).toISOString();
      const old = new Date(now - 3600_000).toISOString();
      await enqueueJob(db, { type: 'left:m', queue: 'bulk' });
      await enqueueJob(db, { type: 'left:m', queue: 'bulk' });
      await enqueueJob(db, { type: 'left:m', queue: 'mail' });
      await execRun(db.insert(backgroundJobs).values({
        id: 'stuck-1', type: 'left:m', payloadJson: '{}', status: 'running', queue: 'bulk',
        attempts: 1, maxAttempts: 3, runAt: old, lockedAt: old, createdAt: old, updatedAt: old,
      }));
      for (let i = 0; i < 25; i += 1) await enqueueJob(db, { type: 'left:m', queue: `q${i}` });
      const metrics = await renderMetrics(db, '0.1.0', now);
      expect(metrics).toContain('mayo_jobs_by_queue{queue="bulk",status="pending"} 2');
      expect(metrics).toContain('mayo_jobs_by_queue{queue="bulk",status="running"} 1');
      expect(metrics).toContain('mayo_jobs_stuck_running 1');
      expect(metrics).toContain('queue="other"');
      const series = metrics.split('\n').filter((l) => l.startsWith('mayo_jobs_by_queue{'));
      expect(series.length).toBeLessThanOrEqual(21 * 5);
      expect(iso).toBeTruthy();
    } finally {
      close();
    }
  });

  it('164: scrub covers pin/mfa phrases, provider keys, any Authorization scheme and cut-off private keys', () => {
    expect(scrubLine('pin is 1234')).not.toContain('1234');
    expect(scrubLine('pin=1234')).not.toContain('1234');
    expect(scrubLine('verification code 998877')).not.toContain('998877');
    expect(scrubLine('mfa code 112233')).not.toContain('112233');
    expect(scrubLine(`stripe ${'sk'}_live_${'A'.repeat(24)}`)).not.toContain('sk_live_');
    expect(scrubLine('Authorization: Token abcdef123456')).not.toContain('abcdef123456');
    const cutOff = ['-----BEGIN PRIVATE KEY-----', 'MIIBshortline', 'anotherline'].join('\n');
    expect(scrubText(cutOff)).not.toContain('MIIBshortline');
    const bundle = buildDiagnosticsBundle({
      version: '1.0.0',
      checks: [{ name: 'x', status: 'ok', detail: 'pin is 1234' }],
      env: { MAYO_AUTH_SEED: 'seed-value-123', NODE_ENV: 'production' },
    });
    expect(bundle).not.toContain('1234');
    expect(bundle).not.toContain('seed-value-123');
    expect(bundle).toContain('MAYO_AUTH_SEED (secret)');
  });
});
