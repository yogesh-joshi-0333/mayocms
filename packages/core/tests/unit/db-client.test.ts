import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { roles, siteSettings } from '../../src/server/db/schema.js';
import { eq } from 'drizzle-orm';

describe('TASK-102 & TASK-103: SQLite WAL Client & Core Schema Migrations', () => {
  const connections: DatabaseConnection[] = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    while (connections.length > 0) {
      connections.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('enables WAL mode, foreign keys, and busy_timeout on file-backed SQLite DB', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-db-'));
    tempDirs.push(dir);
    const dbFile = join(dir, 'test.db');

    const conn = createDatabase(dbFile);
    connections.push(conn);

    const journalMode = conn.sqlite.pragma('journal_mode', { simple: true });
    const foreignKeys = conn.sqlite.pragma('foreign_keys', { simple: true });
    const busyTimeout = conn.sqlite.pragma('busy_timeout', { simple: true });

    expect(journalMode).toBe('wal');
    expect(foreignKeys).toBe(1);
    expect(busyTimeout).toBe(5000);
  });

  it('runs Drizzle migrations cleanly and supports CRUD on core tables', () => {
    const conn = createDatabase(':memory:');
    connections.push(conn);

    runMigrations(conn.db);

    conn.db
      .insert(roles)
      .values({
        id: 'super-admin',
        name: 'Super Administrator',
        description: 'Full system access',
        isSystem: true,
      })
      .run();

    const foundRole = conn.db
      .select()
      .from(roles)
      .where(eq(roles.id, 'super-admin'))
      .get();

    expect(foundRole).toBeDefined();
    expect(foundRole?.name).toBe('Super Administrator');
    expect(foundRole?.isSystem).toBe(true);

    conn.db
      .insert(siteSettings)
      .values({
        key: 'site_title',
        value: 'My Mayo Site',
        isPublic: true,
      })
      .run();

    const setting = conn.db
      .select()
      .from(siteSettings)
      .where(eq(siteSettings.key, 'site_title'))
      .get();

    expect(setting?.value).toBe('My Mayo Site');
  });
});
