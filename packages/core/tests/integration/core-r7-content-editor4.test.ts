import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import { onSqlite } from '../helpers/dialect.js';
import {
  findMediaReferrers,
  findUsedMediaIds,
  rebuildMediaUsageIndex,
} from '../../src/server/services/media/media-usage.js';
import {
  beginImportProgress,
  finishImportProgress,
  isImportProgressStale,
  readImportProgress,
  updateImportProgress,
} from '../../src/server/services/importer/import-progress.js';
import { isSecretSettingKey } from '../../src/server/services/shared/secret-settings.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const ASSET = '11111111-1111-4111-8111-111111111111';
const UNUSED = '22222222-2222-4222-8222-222222222222';
const POST = '33333333-3333-4333-8333-333333333333';

describe.skipIf(!onSqlite)('core round 7 content/editor4: media_usage index + import progress', () => {
  let dir: string;
  let conn: DatabaseConnection;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r7-'));
    conn = createDatabase(join(dir, 'a.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const sqlite = requireSqlite(conn);
    sqlite.prepare("INSERT INTO roles (id, name) VALUES ('admin', 'Admin')").run();
    sqlite
      .prepare(
        "INSERT INTO users (id, username, email, password_hash, display_name, role_id) VALUES ('u1', 'admin', 'a@example.com', 'x', 'Admin', 'admin')"
      )
      .run();
    sqlite
      .prepare("INSERT INTO custom_post_types (id, slug, singular_name, plural_name) VALUES ('pt1', 'post', 'Post', 'Posts')")
      .run();
    const asset = sqlite.prepare(
      'INSERT INTO media_assets (id, file_name, original_name, mime_type, file_size, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)'
    );
    asset.run(ASSET, `2026/01/${ASSET}.webp`, 'a.png', 'image/webp', 10, 'u1');
    asset.run(UNUSED, `2026/01/${UNUSED}.webp`, 'b.png', 'image/webp', 10, 'u1');
    sqlite
      .prepare(
        'INSERT INTO posts (id, post_type_slug, title, slug, content_blocks, featured_image_id, author_id, og_image) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(POST, 'post', 'Hello', 'hello', JSON.stringify([{ type: 'image', attrs: { src: `/uploads/${ASSET}.webp` } }]), ASSET, 'u1', `/uploads/${ASSET}.webp`);
    sqlite.prepare("INSERT INTO site_settings (key, value, is_public) VALUES ('site_logo', ?, 1)").run(`/uploads/${ASSET}.webp`);
  });

  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the media_usage table and rebuilds it from content, settings and featured images', async () => {
    const result = await rebuildMediaUsageIndex(conn.db);
    expect(result.rows).toBe(4);
    expect(result.assets).toBe(1);
    const rows = requireSqlite(conn)
      .prepare('SELECT media_id, kind, referrer_id, label FROM media_usage ORDER BY kind, referrer_id')
      .all() as Array<{ media_id: string; kind: string; referrer_id: string; label: string }>;
    expect(rows.map((r) => r.kind).sort()).toEqual(['featured_image', 'post', 'seo_image', 'setting']);
    expect(rows.every((r) => r.media_id === ASSET)).toBe(true);
    expect(rows.find((r) => r.kind === 'setting')?.referrer_id).toBe('site_logo');
  });

  it('findMediaReferrers refreshes the index so a removed reference stops blocking', async () => {
    expect((await findMediaReferrers(conn.db, ASSET)).length).toBe(4);
    requireSqlite(conn).prepare("UPDATE posts SET content_blocks = '[]', featured_image_id = NULL, og_image = NULL").run();
    requireSqlite(conn).prepare("DELETE FROM site_settings WHERE key = 'site_logo'").run();
    expect(await findMediaReferrers(conn.db, ASSET)).toEqual([]);
    const count = requireSqlite(conn).prepare('SELECT COUNT(*) AS n FROM media_usage').get() as { n: number };
    expect(count.n).toBe(0);
  });

  it('findUsedMediaIds reads the rebuilt index and excludes unused assets', async () => {
    const used = await findUsedMediaIds(conn.db);
    expect(used.has(ASSET)).toBe(true);
    expect(used.has(UNUSED)).toBe(false);
  });

  it('persists import progress privately and marks a long-silent run interrupted', async () => {
    expect(isSecretSettingKey('import_progress')).toBe(true);
    const started = new Date('2026-12-31T00:00:00.000Z');
    await beginImportProgress(conn.db, 'wxr', started);
    await updateImportProgress(conn.db, 3, 10, new Date('2026-12-31T00:01:00.000Z'));
    const running = await readImportProgress(conn.db, new Date('2026-12-31T00:02:00.000Z'));
    expect(running).toMatchObject({ running: true, done: 3, total: 10, format: 'wxr' });
    expect(running?.interrupted).toBeFalsy();
    const stale = await readImportProgress(conn.db, new Date('2026-12-31T01:00:00.000Z'));
    expect(stale?.interrupted).toBe(true);
    expect(isImportProgressStale(stale!, new Date('2026-12-31T01:00:00.000Z'))).toBe(true);
    const row = requireSqlite(conn).prepare("SELECT is_public FROM site_settings WHERE key = 'import_progress'").get() as {
      is_public: number;
    };
    expect(row.is_public).toBe(0);
    await finishImportProgress(
      conn.db,
      { importedTerms: 0, importedPosts: 3, importedPages: 0, skipped: 0, errors: [] },
      new Date('2026-12-31T01:01:00.000Z')
    );
    const done = await readImportProgress(conn.db, new Date('2026-12-31T02:00:00.000Z'));
    expect(done).toMatchObject({ running: false, done: 3, total: 10 });
    expect(done?.report?.importedPosts).toBe(3);
    expect(done?.interrupted).toBeFalsy();
  });
});
