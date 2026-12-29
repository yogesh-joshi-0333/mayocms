import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { createDatabase, type MayoDB } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import {
  createDownloadToken,
  deletePluginFile,
  listPluginFiles,
  pluginFilesDir,
  putPluginFile,
  verifyDownloadToken,
} from '../../src/server/services/plugins/plugin-files.js';
import { isValidPluginPermission, describePermissionPlainEnglish } from '../../src/server/services/plugins/plugin-permissions.js';
import { downloadsRouter } from '../../src/server/routes/downloads.js';

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('R2.3 protected downloads (files:private)', () => {
  let siteDir: string;
  let db: MayoDB;
  let close: () => void;

  beforeEach(() => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-pfiles-'));
    const conn = createDatabase(':memory:');
    db = conn.db;
    close = conn.close;
    runMigrations(db);
    resetRateLimiters();
  });
  afterEach(() => {
    close();
    rmSync(siteDir, { recursive: true, force: true });
  });

  it('is a known permission with a plain-English description', () => {
    expect(isValidPluginPermission('files:private')).toBe(true);
    expect(describePermissionPlainEnglish('files:private')).toMatch(/download links/);
  });

  it('stores files outside uploads, per plugin, and refuses folders or ".."', () => {
    expect(putPluginFile('shop', 'ebook.pdf', b64('PDF!'), siteDir)).toEqual({ name: 'ebook.pdf', size: 4 });
    expect(pluginFilesDir('shop', siteDir)).toBe(join(siteDir, 'data', 'private-files', 'shop'));
    expect(listPluginFiles('shop', siteDir)).toEqual([{ name: 'ebook.pdf', size: 4 }]);
    expect(listPluginFiles('other', siteDir)).toEqual([]);
    for (const bad of ['../x', 'a/b', 'a\\b', '..', '.env', '', 'a..b']) {
      expect(() => putPluginFile('shop', bad, b64('x'), siteDir)).toThrow(/name/);
    }
    expect(() => putPluginFile('shop', 'x.bin', 'not base64!', siteDir)).toThrow(/base64/);
    expect(deletePluginFile('shop', 'ebook.pdf', siteDir)).toBe(true);
    expect(existsSync(join(siteDir, 'data', 'private-files', 'shop', 'ebook.pdf'))).toBe(false);
    expect(deletePluginFile('shop', 'ebook.pdf', siteDir)).toBe(false);
  });

  it('signs short-lived tokens that cannot be altered or reused after expiry', async () => {
    const now = 1_000_000;
    const { token, expiresAt } = await createDownloadToken(db, 'shop', 'ebook.pdf', { ttlSeconds: 60, filename: 'My-Book.pdf' }, now);
    expect(expiresAt).toBe(now + 60_000);
    expect(await verifyDownloadToken(db, token, now + 59_000)).toEqual({ plugin: 'shop', name: 'ebook.pdf', filename: 'My-Book.pdf', expiresAt, maxUses: null, tokenId: null });
    expect(await verifyDownloadToken(db, token, now + 60_000)).toBeNull();
    const [payload, sig] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ p: 'shop', f: 'other.pdf', n: 'other.pdf', e: now + 60_000 })).toString('base64url');
    expect(await verifyDownloadToken(db, `${forged}.${sig}`, now)).toBeNull();
    expect(await verifyDownloadToken(db, `${payload}.${sig}x`, now)).toBeNull();
    await expect(createDownloadToken(db, 'shop', 'ebook.pdf', { ttlSeconds: 86_401 })).rejects.toThrow(/ttlSeconds/);
    await expect(createDownloadToken(db, 'shop', '../etc', {})).rejects.toThrow(/name/);
  });

  describe('GET /downloads/:token', () => {
    let server: Server;
    let base: string;
    let allowed: Set<string>;
    beforeEach(async () => {
      allowed = new Set(['shop']);
      const app = express();
      app.use('/downloads', downloadsRouter({ getDb: () => db, siteDir, pluginAllowed: (s) => allowed.has(s) }));
      server = app.listen(0);
      await new Promise<void>((r) => server.once('listening', () => r()));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(() => new Promise<void>((r) => server.close(() => r())));

    it('serves the file as an attachment for a valid link only', async () => {
      putPluginFile('shop', 'ebook.pdf', b64('<script>alert(1)</script>'), siteDir);
      const { token } = await createDownloadToken(db, 'shop', 'ebook.pdf', { filename: 'Book.pdf' });
      const res = await fetch(`${base}/downloads/${token}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toBe('attachment; filename="Book.pdf"');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(await res.text()).toBe('<script>alert(1)</script>');

      expect((await fetch(`${base}/downloads/${token}x`)).status).toBe(404);
      const { token: missing } = await createDownloadToken(db, 'shop', 'gone.pdf');
      expect((await fetch(`${base}/downloads/${missing}`)).status).toBe(404);
      allowed.clear();
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(404);
    });

    it('enforces maxUses: the link stops working after that many downloads (#100)', async () => {
      putPluginFile('shop', 'ebook.pdf', b64('PDF!'), siteDir);
      const { token } = await createDownloadToken(db, 'shop', 'ebook.pdf', { maxUses: 2 });
      expect((await verifyDownloadToken(db, token))?.maxUses).toBe(2);
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(200);
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(200);
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(404);
      // A second link for the same file has its own count.
      const { token: other } = await createDownloadToken(db, 'shop', 'ebook.pdf', { maxUses: 1 });
      expect((await fetch(`${base}/downloads/${other}`)).status).toBe(200);
      expect((await fetch(`${base}/downloads/${other}`)).status).toBe(404);
    });

    it('does not spend a use on a refused download (plugin off, file missing)', async () => {
      putPluginFile('shop', 'ebook.pdf', b64('PDF!'), siteDir);
      const { token } = await createDownloadToken(db, 'shop', 'ebook.pdf', { maxUses: 1 });
      allowed.clear();
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(404);
      allowed.add('shop');
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(200);
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(404);
    });

    it('spends a use only on a full GET: HEAD and Range do not count (#100)', async () => {
      putPluginFile('shop', 'ebook.pdf', b64('PDF!'), siteDir);
      const { token } = await createDownloadToken(db, 'shop', 'ebook.pdf', { maxUses: 1 });
      const head = await fetch(`${base}/downloads/${token}`, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers.get('content-length')).toBe('4');
      expect(await head.text()).toBe('');
      // A Range request is refused without the file, so it cannot bypass the limit either.
      const range = await fetch(`${base}/downloads/${token}`, { headers: { range: 'bytes=0-1' } });
      expect(range.status).toBe(416);
      expect(range.headers.get('content-range')).toBe('bytes */4');
      expect(await range.text()).not.toContain('PDF!');
      // Neither spent the one use: the full GET still works, and only once.
      const get = await fetch(`${base}/downloads/${token}`);
      expect(get.status).toBe(200);
      expect(await get.text()).toBe('PDF!');
      expect((await fetch(`${base}/downloads/${token}`)).status).toBe(404);
      // Once spent, HEAD and Range get the same 404 as GET.
      expect((await fetch(`${base}/downloads/${token}`, { method: 'HEAD' })).status).toBe(404);
      expect((await fetch(`${base}/downloads/${token}`, { headers: { range: 'bytes=0-1' } })).status).toBe(404);
    });

    it('serves an unlimited link in full when a Range header is sent (#100)', async () => {
      putPluginFile('shop', 'ebook.pdf', b64('PDF!'), siteDir);
      const { token } = await createDownloadToken(db, 'shop', 'ebook.pdf');
      // Resume / download-manager probes must not break links without a use
      // limit: as before maxUses, the whole file is served with a 200.
      const range = await fetch(`${base}/downloads/${token}`, { headers: { range: 'bytes=2-' } });
      expect(range.status).toBe(200);
      expect(range.headers.get('content-length')).toBe('4');
      expect(await range.text()).toBe('PDF!');
      const again = await fetch(`${base}/downloads/${token}`, { headers: { range: 'bytes=0-1' } });
      expect(again.status).toBe(200);
      expect(await again.text()).toBe('PDF!');
    });

    it('refuses a maxUses outside 1..1000', async () => {
      for (const maxUses of [0, -1, 1.5, 1001, '2']) {
        await expect(createDownloadToken(db, 'shop', 'ebook.pdf', { maxUses })).rejects.toThrow(/maxUses/);
      }
    });
  });
});
