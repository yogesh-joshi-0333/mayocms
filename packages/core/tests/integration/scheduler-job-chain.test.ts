import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { backgroundJobs } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { enqueueJob, listJobs, processNextJob, startJobWorker } from '../../src/server/services/jobs/job-queue.js';

describe('recurring scheduled-publish job keeps running', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const db = () => getDatabase(process.env.DATABASE_PATH).db;
  const sqlite = () => getDatabase(process.env.DATABASE_PATH).sqlite!;
  const clearPublishJobs = () => sqlite().prepare(`DELETE FROM background_jobs WHERE type = 'post:publish-due'`).run();

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-jobchain-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({
        siteTitle: 'Jobs',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'SuperSecret123!',
        databaseType: 'sqlite',
      }),
    });
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    process.env.DATABASE_PATH = prev.db;
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a fresh install seeds the recurring publish job on the chosen database', async () => {
    expect((await listJobs(db(), { type: 'post:publish-due', status: 'pending' })).length).toBe(1);
  });

  it('queues the next run even when publishing fails three times in a row', async () => {
    clearPublishJobs();
    await enqueueJob(db(), { type: 'post:publish-due', payload: { recurring: true, intervalMs: 60_000 } });
    // Make publishing fail: the scheduler cannot read the posts table.
    sqlite().exec('ALTER TABLE posts RENAME TO posts_hidden');
    try {
      const future = new Date(Date.now() + 3_600_000).toISOString();
      for (let i = 0; i < 3; i++) {
        const job = await processNextJob(db(), future);
        expect(job?.type).toBe('post:publish-due');
        expect(job?.status).not.toBe('completed');
      }
    } finally {
      sqlite().exec('ALTER TABLE posts_hidden RENAME TO posts');
    }
    const pending = await listJobs(db(), { type: 'post:publish-due', status: 'pending' });
    expect(pending.length).toBe(1);
  });

  it('the worker re-seeds the recurring job when none is pending', async () => {
    clearPublishJobs();
    const stop = startJobWorker(50);
    try {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if ((await listJobs(db(), { type: 'post:publish-due' })).length > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      stop();
    }
    expect((await listJobs(db(), { type: 'post:publish-due' })).length).toBeGreaterThan(0);
  });

  it('the worker prunes completed jobs older than 7 days', async () => {
    const old = await enqueueJob(db(), { type: 'noop:test' });
    const recent = await enqueueJob(db(), { type: 'noop:test' });
    const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000).toISOString();
    await db().update(backgroundJobs).set({ status: 'completed', completedAt: eightDaysAgo }).where(eq(backgroundJobs.id, old.id));
    await db().update(backgroundJobs).set({ status: 'completed', completedAt: new Date().toISOString() }).where(eq(backgroundJobs.id, recent.id));
    const stop = startJobWorker(50);
    try {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (!sqlite().prepare('SELECT 1 FROM background_jobs WHERE id = ?').get(old.id)) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      stop();
    }
    expect(sqlite().prepare('SELECT 1 FROM background_jobs WHERE id = ?').get(old.id)).toBeUndefined();
    expect(sqlite().prepare('SELECT 1 FROM background_jobs WHERE id = ?').get(recent.id)).toBeTruthy();
  });
});
