import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { roles } from '../../src/server/db/schema.js';
import { execAll, execGet, execRun, execTransaction } from '../../src/server/db/async-adapter.js';
import { eq } from 'drizzle-orm';

describe('Phase 2: Async Data Layer Adapter', () => {
  it('executes synchronous SQLite Drizzle queries via async execGet/execAll/execRun', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      await execRun(
        db.insert(roles).values({
          id: 'async-test',
          name: 'Async Test',
          description: 'Test role',
          isSystem: false,
        })
      );

      const one = await execGet(db.select().from(roles).where(eq(roles.id, 'async-test')));
      expect(one?.name).toBe('Async Test');

      const all = await execAll(db.select().from(roles));
      expect(all.some((r) => r.id === 'async-test')).toBe(true);

      // Transaction commit
      await execTransaction(db, async (tx) => {
        await execRun(
          tx.insert(roles).values({ id: 'tx-ok', name: 'TX OK', description: 'ok', isSystem: false })
        );
      });
      expect((await execGet(db.select().from(roles).where(eq(roles.id, 'tx-ok'))))?.id).toBe('tx-ok');

      // Transaction rollback on error
      await expect(
        execTransaction(db, async (tx) => {
          await execRun(
            tx.insert(roles).values({ id: 'tx-fail', name: 'TX Fail', description: 'fail', isSystem: false })
          );
          throw new Error('Abort TX');
        })
      ).rejects.toThrow('Abort TX');
      expect(await execGet(db.select().from(roles).where(eq(roles.id, 'tx-fail')))).toBeUndefined();
    } finally {
      close();
    }
  });

  it('executes async Promise-based PostgreSQL-style queries identically', async () => {
    const row = await execGet(Promise.resolve([{ id: 'pg-1', name: 'PG Role' }]));
    expect(row).toEqual({ id: 'pg-1', name: 'PG Role' });

    const rows = await execAll(Promise.resolve([{ id: 'pg-1' }, { id: 'pg-2' }]));
    expect(rows).toHaveLength(2);

    await expect(execRun(Promise.resolve({ rowCount: 1 }))).resolves.toBeUndefined();
  });
});
