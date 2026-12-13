import { describe, it, expect } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { getPluginProcessPid } from '../../src/server/services/plugins/plugin-loader.js';
import { shutdownServer } from '../../src/server/shutdown.js';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('server shutdown', () => {
  it('stops the workers, ends plugin processes and closes the database', async () => {
    const siteDir = mkdtempSync(join(tmpdir(), 'mayo-shutdown-'));
    const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    try {
      resetRateLimiters();
      const app = await createApp({ logger: pino({ level: 'silent' }) });
      const server: Server = app.listen(0);
      await new Promise<void>((r) => server.once('listening', () => r()));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      let cookie = '';
      const post = (path: string, body: unknown) =>
        fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie }, body: JSON.stringify(body) });
      await post('/api/v1/setup/install', { siteTitle: 'S', adminUsername: 'admin', adminEmail: 'a@s.test', adminPassword: 'Password123' });
      cookie = ((await post('/api/v1/auth/login', { email: 'a@s.test', password: 'Password123' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const zip = new AdmZip();
      zip.addFile('quiet/plugin.json', Buffer.from(JSON.stringify({ slug: 'quiet', name: 'Quiet', version: '1.0.0', entry: 'index.cjs', permissions: [] })));
      zip.addFile('quiet/index.cjs', Buffer.from('module.exports = { register() {} };'));
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(zip.toBuffer())], { type: 'application/zip' }), 'quiet.zip');
      expect((await fetch(`${baseUrl}/api/v1/plugins/upload`, { method: 'POST', headers: { Origin: baseUrl, Cookie: cookie }, body: form })).status).toBe(201);
      expect((await post('/api/v1/plugins/quiet/toggle', { grantedPermissions: [] })).status).toBe(200);
      const pid = getPluginProcessPid('quiet')!;
      expect(alive(pid)).toBe(true);

      const sqlite = getDatabase(process.env.DATABASE_PATH).sqlite;
      let stopped = 0;
      await shutdownServer(server, [() => stopped++, () => stopped++]);

      expect(stopped).toBe(2);
      expect(server.listening).toBe(false);
      expect(getPluginProcessPid('quiet')).toBeUndefined();
      for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
      expect(alive(pid)).toBe(false);
      if (sqlite) expect(sqlite.open).toBe(false);
    } finally {
      closeDatabase();
      if (prev.site === undefined) delete process.env.MAYO_SITE_DIR;
      else process.env.MAYO_SITE_DIR = prev.site;
      if (prev.db === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = prev.db;
      rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
