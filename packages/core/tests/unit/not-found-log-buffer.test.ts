import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  clearAllNotFound,
  clearNotFound,
  flushNotFoundLog,
  listNotFound,
  MAX_NOT_FOUND_PATHS,
  pendingNotFoundPaths,
  recordNotFound,
  resetNotFoundBuffer,
} from '../../src/server/services/content/redirect-service.js';

let conn: DatabaseConnection | undefined;
afterEach(() => {
  resetNotFoundBuffer();
  conn?.close();
  conn = undefined;
});
const setup = () => {
  conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  return conn.db as never;
};
const storedRows = () =>
  conn!.sqlite.prepare('SELECT path, hits FROM not_found_log ORDER BY hits DESC, path').all() as Array<{
    path: string;
    hits: number;
  }>;

describe('404 log buffering (unauthenticated flood guard)', () => {
  it('does no database write per 404: a burst is aggregated in memory until the flush', async () => {
    const db = setup();
    for (let i = 0; i < 50; i++) await recordNotFound(db, '/missing-page');
    for (let i = 0; i < 20; i++) await recordNotFound(db, `/missing-${i}`);
    // Nothing has reached the database yet, however many 404s arrived.
    expect(storedRows()).toEqual([]);
    expect(pendingNotFoundPaths()).toBe(21);

    await flushNotFoundLog(db);
    const rows = storedRows();
    expect(rows).toHaveLength(21);
    expect(rows[0]).toEqual({ path: '/missing-page', hits: 50 });
    expect(pendingNotFoundPaths()).toBe(0);

    // A second flush with an empty buffer writes nothing and counts stay put.
    await flushNotFoundLog(db);
    expect(storedRows()[0]).toEqual({ path: '/missing-page', hits: 50 });

    // Later hits add onto the stored count in one aggregated write.
    for (let i = 0; i < 3; i++) await recordNotFound(db, '/missing-page');
    await flushNotFoundLog(db);
    expect(storedRows()[0]).toEqual({ path: '/missing-page', hits: 53 });
  });

  it('bounds the buffer: distinct paths past the cap are dropped, never queued without limit', async () => {
    const db = setup();
    for (let i = 0; i < MAX_NOT_FOUND_PATHS + 200; i++) await recordNotFound(db, `/flood-${i}`);
    expect(pendingNotFoundPaths()).toBe(MAX_NOT_FOUND_PATHS);
    await flushNotFoundLog(db);
    expect(storedRows().length).toBeLessThanOrEqual(MAX_NOT_FOUND_PATHS);
  });

  it('prunes once per flush so the stored log stays within the cap', async () => {
    const db = setup();
    const insert = conn!.sqlite.prepare(
      'INSERT INTO not_found_log (path, hits, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)'
    );
    for (let i = 0; i < MAX_NOT_FOUND_PATHS; i++) {
      insert.run(`/kept-${i}`, 10, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    }
    await recordNotFound(db, '/brand-new-missing');
    await flushNotFoundLog(db);
    expect(storedRows()).toHaveLength(MAX_NOT_FOUND_PATHS);
  });

  it('listing flushes first, and clearing drops buffered lines so they cannot reappear', async () => {
    const db = setup();
    await recordNotFound(db, '/seen-in-admin');
    await recordNotFound(db, '/seen-in-admin');
    const items = await listNotFound(db);
    expect(items[0]).toMatchObject({ path: '/seen-in-admin', hits: 2 });

    await recordNotFound(db, '/dismissed-while-buffered');
    await clearNotFound(db, '/dismissed-while-buffered');
    await flushNotFoundLog(db);
    expect(storedRows().some((r) => r.path === '/dismissed-while-buffered')).toBe(false);

    await recordNotFound(db, '/cleared-while-buffered');
    await clearAllNotFound(db);
    await flushNotFoundLog(db);
    expect(storedRows()).toEqual([]);
  });

  it('still skips reserved and asset paths without buffering them', async () => {
    const db = setup();
    await recordNotFound(db, '/api/v1/nope');
    await recordNotFound(db, '/favicon.ico');
    await recordNotFound(db, '/feed.xml');
    expect(pendingNotFoundPaths()).toBe(0);
    await flushNotFoundLog(db);
    expect(storedRows()).toEqual([]);
  });
});
