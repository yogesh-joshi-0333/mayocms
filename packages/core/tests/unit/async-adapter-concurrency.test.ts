import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { roles } from '../../src/server/db/schema.js';
import { execGet, execRun, execTransaction } from '../../src/server/db/async-adapter.js';

const role = (id: string) => ({ id, name: id, description: id, isSystem: false });
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe('execTransaction concurrency on SQLite (B4)', () => {
  it('serialises overlapping transactions instead of failing with a nested BEGIN', async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const a = execTransaction(db, async (tx) => {
        await execRun(tx.insert(roles).values(role('tx-a1')));
        await tick();
        await execRun(tx.insert(roles).values(role('tx-a2')));
      });
      const b = execTransaction(db, async (tx) => {
        await execRun(tx.insert(roles).values(role('tx-b1')));
      });
      await Promise.all([a, b]);
      for (const id of ['tx-a1', 'tx-a2', 'tx-b1']) {
        expect((await execGet(db.select().from(roles).where(eq(roles.id, id))))?.id).toBe(id);
      }
    } finally {
      close();
    }
  });

  it("does not let another request's write be rolled back with someone else's failed transaction", async () => {
    const { db, close } = createDatabase(':memory:');
    try {
      runMigrations(db);
      const failing = execTransaction(db, async (tx) => {
        await execRun(tx.insert(roles).values(role('tx-doomed')));
        await tick(10);
        throw new Error('boom');
      });
      // An unrelated request writes while the transaction above is open.
      await tick(2);
      const outside = execRun(db.insert(roles).values(role('outside-write')));
      await expect(failing).rejects.toThrow('boom');
      await outside;

      expect(await execGet(db.select().from(roles).where(eq(roles.id, 'tx-doomed')))).toBeUndefined();
      expect((await execGet(db.select().from(roles).where(eq(roles.id, 'outside-write'))))?.id).toBe(
        'outside-write'
      );
    } finally {
      close();
    }
  });
});
