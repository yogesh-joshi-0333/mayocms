import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';

describe('TASK-101: Unified Express + Astro Server Scaffold', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const logger = pino({ level: 'silent' });
    const app = await createApp({ logger });
    server = createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral port');
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('redirects root requests to /setup when installed.lock is absent', async () => {
    const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/setup');
  });

  it('returns 200 on GET /api/v1/setup/health with isInstalled: false', async () => {
    const res = await fetch(`${baseUrl}/api/v1/setup/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { isInstalled: boolean; nodeVersion: string; isNodeSupported: boolean };
    };
    expect(body.success).toBe(true);
    expect(body.data.isInstalled).toBe(false);
    expect(body.data.isNodeSupported).toBe(true);
    expect(body.data.nodeVersion).toMatch(/^v\d+/);
  });

  it('returns 503 SYSTEM_NOT_INSTALLED on non-setup API routes before install', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('SYSTEM_NOT_INSTALLED');
  });
});
