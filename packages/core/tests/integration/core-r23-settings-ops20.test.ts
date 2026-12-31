import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { runCli } from '../../src/server/cli.js';

const KEYS = [
  'MAYO_SITE_DIR',
  'DATABASE_PATH',
  'METRICS_TOKEN',
  'CRON_SECRET',
  'MAYO_PACKAGES_STORE',
  'MAYO_PACKAGES_READONLY',
  'MAYO_SUPERVISED',
  'MAYO_SHARED_STATE',
] as const;

describe('settings/ops20: endpoint switches are visible, short secrets stay off', () => {
  let tempBaseDir: string;
  let server: Server;
  let baseUrl: string;
  const prev = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  beforeAll(async () => {
    tempBaseDir = mkdtempSync(join(tmpdir(), 'mayo-ops20-'));
    process.env.MAYO_SITE_DIR = tempBaseDir;
    process.env.DATABASE_PATH = join(tempBaseDir, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server?.close();
    closeDatabase();
    for (const k of KEYS) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    rmSync(tempBaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('metrics carries the switch gauges and never the cron secret', async () => {
    process.env.METRICS_TOKEN = 'metrics-token-123456';
    process.env.CRON_SECRET = 'cron-secret-1234567';
    process.env.MAYO_PACKAGES_STORE = 'db';
    delete process.env.MAYO_PACKAGES_READONLY;
    process.env.MAYO_SUPERVISED = '1';
    process.env.MAYO_SHARED_STATE = 'db';
    try {
      const res = await fetch(`${baseUrl}/metrics`, { headers: { Authorization: 'Bearer metrics-token-123456' } });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('mayo_database_up 1');
      expect(text).toContain('mayo_cron_endpoint_enabled 1');
      expect(text).toContain('mayo_packages_in_database 1');
      expect(text).toContain('mayo_packages_readonly 0');
      expect(text).toContain('mayo_supervised 1');
      expect(text).toContain('mayo_shared_state_database 1');
      expect(text).not.toContain('cron-secret-1234567');
      expect(text).not.toContain('metrics-token-123456');
    } finally {
      delete process.env.MAYO_PACKAGES_STORE;
      delete process.env.MAYO_SUPERVISED;
      delete process.env.MAYO_SHARED_STATE;
    }
  });

  it('a too-short metrics token or cron secret leaves its endpoint off (404), as doctor warns', async () => {
    process.env.METRICS_TOKEN = 'short';
    process.env.CRON_SECRET = 'short';
    try {
      expect((await fetch(`${baseUrl}/metrics`, { headers: { Authorization: 'Bearer short' } })).status).toBe(404);
      expect(
        (await fetch(`${baseUrl}/api/v1/jobs/run`, { method: 'POST', headers: { Authorization: 'Bearer short' } })).status
      ).toBe(404);
      const report = JSON.parse(
        await runCli(['doctor', '--json'], { baseDir: tempBaseDir, dbPath: join(tempBaseDir, 'data', 'mayo.db') })
      ) as { checks: Array<{ name: string; status: string; detail: string }> };
      const metrics = report.checks.find((c) => c.name === 'metrics endpoint');
      const cron = report.checks.find((c) => c.name === 'scheduled-jobs endpoint');
      expect(metrics?.status).toBe('warn');
      expect(cron?.status).toBe('warn');
      expect(JSON.stringify(report)).not.toContain('Bearer short');
    } finally {
      delete process.env.METRICS_TOKEN;
      delete process.env.CRON_SECRET;
    }
  });
});
