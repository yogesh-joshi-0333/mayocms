import { describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { customPostTypes, mediaAssets, roles, users } from '../../src/server/db/schema.js';
import { processAndStoreMedia, replaceMediaAsset } from '../../src/server/services/media/media-service.js';
import { migrateMediaStorage } from '../../src/server/services/media/media-migrate.js';
import type { StorageProvider } from '../../src/server/services/media/storage-provider.js';
import { createUploadItem, markUpload, mergeUploadQueue } from '../../src/admin/upload-queue.js';

function memoryStorage(seed: Record<string, Buffer> = {}): StorageProvider & { files: Map<string, Buffer> } {
  const files = new Map(Object.entries(seed));
  return {
    files,
    putObject: async (key, body) => { files.set(key, Buffer.from(body)); return `/uploads/${key}`; },
    getObject: async (key) => {
      const found = files.get(key);
      if (!found) throw new Error(`Storage object '${key}' not found.`);
      return Buffer.from(found);
    },
    deleteObject: async (key) => { files.delete(key); },
    getPublicUrl: (key) => `/uploads/${key}`,
    headObject: async (key) => {
      const found = files.get(key);
      return found ? { size: found.length, contentType: null, etag: null } : null;
    },
  };
}

async function seedDb() {
  const { db, close } = createDatabase(':memory:');
  runMigrations(db);
  await db.insert(roles).values({ id: 'super-admin', name: 'Super Admin', description: 'All', isSystem: true });
  await db.insert(customPostTypes).values({ id: 'cpt-post', slug: 'post', singularName: 'Post', pluralName: 'Posts', isPublic: true, hasArchive: true, isSystem: true });
  const now = new Date().toISOString();
  await db.insert(users).values({ id: 'u1', username: 'admin', email: 'a@example.com', passwordHash: 'x', displayName: 'Admin', roleId: 'super-admin', createdAt: now, updatedAt: now });
  return { db, close, now };
}

const pdf = (label: string) => Buffer.from(`%PDF-1.4\n${label}\n%%EOF\n`);

describe('media lane C (tasks 63/64/74)', () => {
  it('task 64: adding files keeps failed/cancelled uploads retryable, drops only finished ones', () => {
    let items = [createUploadItem('a', 'a.jpg', 1), createUploadItem('b', 'b.jpg', 1), createUploadItem('c', 'c.jpg', 1), createUploadItem('d', 'd.jpg', 1)];
    items = markUpload(items, 'a', { status: 'done', progress: 100 });
    items = markUpload(items, 'b', { status: 'failed', error: 'Too large' });
    items = markUpload(items, 'c', { status: 'cancelled', error: 'Cancelled.' });
    const merged = mergeUploadQueue(items, [createUploadItem('e', 'e.jpg', 1)]);
    expect(merged.map((i) => i.id)).toEqual(['b', 'c', 'd', 'e']);
    expect(merged.find((i) => i.id === 'b')?.error).toBe('Too large');
  });

  it('task 63: a database failure after replace writes restores the old bytes', async () => {
    const { db, close } = await seedDb();
    const storage = memoryStorage();
    const stored = await processAndStoreMedia(db, {
      buffer: pdf('old'), originalName: 'old.pdf', uploadedBy: 'u1', uploadsDir: '/tmp', storage, declaredMime: 'application/pdf',
    });
    const oldBytes = Buffer.from(storage.files.get(stored.fileName)!);
    // Fail only the final row update of the replacement, after its bytes are written.
    db.run(sql.raw(`CREATE TRIGGER fail_replace_update BEFORE UPDATE ON media_assets
      WHEN OLD.id = '${stored.id}' AND NEW.original_name = 'new.pdf'
      BEGIN SELECT RAISE(ABORT, 'forced update failure'); END`));
    await expect(replaceMediaAsset(db, stored.id, {
      buffer: pdf('new-and-longer'), originalName: 'new.pdf', uploadedBy: 'u1', uploadsDir: '/tmp', storage, declaredMime: 'application/pdf',
    })).rejects.toThrow(/forced update failure/);
    expect(storage.files.get(stored.fileName)).toEqual(oldBytes);
    const row = await db.select().from(mediaAssets).where(eq(mediaAssets.id, stored.id)).get();
    expect(row?.originalName).toBe('old.pdf');
    // The temporary fresh asset is gone too.
    expect((await db.select().from(mediaAssets)).map((r) => r.id)).toEqual([stored.id]);
    close();
  });

  it('task 74: media migrate copies main+variants, dry-run writes nothing, rerun resumes by skipping identical objects', async () => {
    const { db, close, now } = await seedDb();
    await db.insert(mediaAssets).values({
      id: 'm1', fileName: '2026/01/pic.webp', originalName: 'pic.jpg', mimeType: 'image/webp', fileSize: 4,
      variantsJson: JSON.stringify({ thumbnail: '/uploads/2026/01/pic-thumb.webp', original: 'https://cdn.example/2026/01/pic-original.jpg' }),
      uploadedBy: 'u1', createdAt: now,
    });
    await db.insert(mediaAssets).values({
      id: 'm2', fileName: '2026/01/doc.pdf', originalName: 'doc.pdf', mimeType: 'application/pdf', fileSize: 3,
      variantsJson: '{}', uploadedBy: 'u1', createdAt: now, deletedAt: now,
    });
    const source = memoryStorage({
      '2026/01/pic.webp': Buffer.from('main'),
      '2026/01/pic-thumb.webp': Buffer.from('th'),
      '2026/01/pic-original.jpg': Buffer.from('orig!'),
      // doc.pdf missing from source: counted, not fatal.
    });
    const target = memoryStorage({ '2026/01/pic-thumb.webp': Buffer.from('th') });

    const dry = await migrateMediaStorage(db, source, target, { dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, assets: 2, objects: 4, copied: 2, skipped: 1, missing: 1, failed: 0 });
    expect([...target.files.keys()]).toEqual(['2026/01/pic-thumb.webp']);

    const done = await migrateMediaStorage(db, source, target, {});
    expect(done).toMatchObject({ copied: 2, skipped: 1, missing: 1, failed: 0, bytesCopied: 9 });
    expect(target.files.get('2026/01/pic.webp')).toEqual(Buffer.from('main'));
    expect(target.files.get('2026/01/pic-original.jpg')).toEqual(Buffer.from('orig!'));
    // Source is never deleted.
    expect(source.files.size).toBe(3);

    // Resume: everything present and identical is skipped, nothing rewritten.
    const again = await migrateMediaStorage(db, source, target, {});
    expect(again).toMatchObject({ copied: 0, skipped: 3, missing: 1, failed: 0 });

    // Same size but different bytes on the target is not "already migrated".
    target.files.set('2026/01/pic.webp', Buffer.from('MAIN'));
    const fixed = await migrateMediaStorage(db, source, target, {});
    expect(fixed).toMatchObject({ copied: 1, skipped: 2 });
    expect(target.files.get('2026/01/pic.webp')).toEqual(Buffer.from('main'));
    close();
  });
});
