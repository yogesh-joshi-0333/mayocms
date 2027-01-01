import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { eq } from 'drizzle-orm';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { execAll, execRun } from '../../src/server/db/async-adapter.js';
import { mediaAssets, notifications, users } from '../../src/server/db/schema.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { LocalStorageProvider } from '../../src/server/services/media/storage-provider.js';
import { normalizeEmbedUrl, oembedEndpointFor } from '../../src/server/services/content/embeds.js';
import { setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { sendNotificationDigests } from '../../src/server/services/notifications/notification-service.js';
import { createMediaFolder, updateMediaFolder } from '../../src/server/services/media/media-folders.js';

// Wave-3 media/storage/embed/notifications leftovers (tasks 63, 65, 72, 74, 79/80).
describe('wave3 media backend', () => {
  let siteDir: string;
  let server: Server;
  let baseUrl: string;
  let adminId = '';
  let cookie = '';
  const sent: MailMessage[] = [];
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH, key: process.env.MAYO_SECRET_KEY };
  const db = () => getDatabase(process.env.DATABASE_PATH!).db;

  beforeAll(async () => {
    siteDir = mkdtempSync(join(tmpdir(), 'mayo-wave3-media-'));
    process.env.MAYO_SITE_DIR = siteDir;
    process.env.DATABASE_PATH = join(siteDir, 'data', 'mayo.db');
    process.env.MAYO_SECRET_KEY = 'a-test-secret-key-that-is-long-enough-123456';
    resetRateLimiters();
    setMailTransport(async (m) => { sent.push(m); return { sent: true }; });
    server = (await createApp({ logger: pino({ level: 'silent' }) })).listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await fetch(`${baseUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ siteTitle: 'W', adminUsername: 'owner', adminEmail: 'owner@w.test', adminPassword: 'SuperSecret123!' }),
    });
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: 'owner@w.test', password: 'SuperSecret123!' }),
    });
    cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const rows = await execAll(db().select({ id: users.id }).from(users));
    adminId = rows[0]!.id;
  });
  afterAll(async () => {
    setMailTransport(null);
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase();
    for (const [k, v] of [['MAYO_SITE_DIR', prev.site], ['DATABASE_PATH', prev.db], ['MAYO_SECRET_KEY', prev.key]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(siteDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('task 74: a symlink inside uploads cannot carry a storage key outside it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mayo-wave3-storage-'));
    try {
      const uploads = join(root, 'uploads');
      const outside = join(root, 'outside');
      mkdirSync(uploads, { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, 'secret.txt'), 'secret');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(outside, join(uploads, 'link'), linkType);
      symlinkSync(join(outside, 'secret.txt'), join(uploads, 'alias.txt'), 'file');
      const storage = new LocalStorageProvider(uploads);

      await expect(storage.putObject('link/evil.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow(/escapes uploads root/);
      expect(existsSync(join(outside, 'evil.txt'))).toBe(false);
      await expect(storage.getObject('link/secret.txt')).rejects.toThrow(/escapes uploads root/);
      await expect(storage.deleteObject('link/secret.txt')).rejects.toThrow(/escapes uploads root/);
      await expect(storage.putObject('alias.txt', Buffer.from('changed'), 'text/plain')).rejects.toThrow(/escapes uploads root/);
      expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('secret');

      // Ordinary keys still work.
      await storage.putObject('2027/01/ok.txt', Buffer.from('ok'), 'text/plain');
      expect((await storage.getObject('2027/01/ok.txt')).toString()).toBe('ok');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('tasks 72/73: a YouTube link keeps its start time, mobile and music links embed too', () => {
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=90')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90');
    expect(normalizeEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90');
    expect(normalizeEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ?start=45')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=45');
    expect(normalizeEmbedUrl('https://m.youtube.com/watch?v=dQw4w9WgXcQ')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(normalizeEmbedUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ&t=7')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=7');
    // A nonsense or hostile start value is dropped, never carried into the frame.
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=90"><script>')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=-5')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    expect(normalizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ?t=0')?.url)
      .toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    // The oEmbed lookup still names the plain watch address.
    expect(decodeURIComponent(oembedEndpointFor('https://youtu.be/dQw4w9WgXcQ?t=90') ?? ''))
      .toContain('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  });

  it('tasks 79/80: one digest email carries at most 50 updates, the rest stay waiting', async () => {
    for (let i = 1; i <= 55; i++) {
      await execRun(db().insert(notifications).values({
        id: randomUUID(), userId: adminId, category: 'jobs',
        title: `Digest item ${i}`, body: '', link: null, emailState: 'digest',
        createdAt: new Date(Date.UTC(2027, 0, 1, 0, 0, i)).toISOString(),
      }));
    }
    const before = sent.length;
    const first = await sendNotificationDigests(db());
    expect(first.sent).toBe(1);
    expect(sent.length).toBe(before + 1);
    expect(sent[before]!.subject).toContain('(50 updates)');
    expect(sent[before]!.text).toContain('Digest item 50');
    expect(sent[before]!.text).not.toContain('Digest item 51');
    const waiting = await execAll(db().select({ id: notifications.id }).from(notifications)
      .where(eq(notifications.emailState, 'digest')));
    expect(waiting).toHaveLength(5);

    const second = await sendNotificationDigests(db());
    expect(second.sent).toBe(1);
    expect(sent[before + 1]!.subject).toContain('(5 updates)');
    expect(sent[before + 1]!.text).toContain('Digest item 55');
  });

  it('task 65: moving a folder counts the folders inside it against the depth limit', async () => {
    let parentId: string | null = null;
    const chain: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const folder = await createMediaFolder(db(), { name: `Wave3 chain ${i}`, parentId });
      chain.push(folder.id);
      parentId = folder.id;
    }
    const branch = await createMediaFolder(db(), { name: 'Wave3 branch', parentId: null });
    const branchChild = await createMediaFolder(db(), { name: 'Wave3 branch child', parentId: branch.id });
    await createMediaFolder(db(), { name: 'Wave3 branch grandchild', parentId: branchChild.id });

    // Branch is 3 deep: under chain 6 its grandchild would sit at depth 9.
    await expect(updateMediaFolder(db(), branch.id, { parentId: chain[5]! }))
      .rejects.toMatchObject({ code: 'FOLDER_TOO_DEEP' });
    // Under chain 5 the deepest folder lands exactly at the limit of 8.
    await updateMediaFolder(db(), branch.id, { parentId: chain[4]! });
  });

  it('task 63: emptying the trash purges past the first 100 files', async () => {
    for (let i = 0; i < 105; i++) {
      const id = randomUUID();
      await execRun(db().insert(mediaAssets).values({
        id, fileName: `2027/01/${id}.webp`, originalName: `wave3-trash-${i}.webp`,
        mimeType: 'image/webp', fileSize: 10, variantsJson: '{}', uploadedBy: adminId, // variantsJson: NOT NULL on Postgres only
        deletedAt: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
      }));
    }
    const res = await fetch(`${baseUrl}/api/v1/media/empty-trash`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, Cookie: cookie },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: { deleted: number; kept: number; truncated: boolean; results: unknown[] } }).data;
    expect(data.deleted).toBe(105);
    expect(data.kept).toBe(0);
    expect(data.truncated).toBe(false);
    expect(data.results).toHaveLength(105);
  });
});
