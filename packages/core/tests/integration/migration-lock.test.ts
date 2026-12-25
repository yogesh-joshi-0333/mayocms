import { describe, expect, it } from 'vitest';
import { withMigrationLock } from '../../src/server/db/migrate.js';
import type { DatabaseConnection } from '../../src/server/db/client.js';

describe('withMigrationLock', () => {
  it('takes and releases the postgres advisory lock around the work, in order', async () => {
    const calls: string[] = [];
    const client = {
      query: async (text: string) => { calls.push(text); },
      release: () => { calls.push('release'); },
    };
    const conn = { postgres: { pool: { connect: async () => client } } } as unknown as DatabaseConnection;
    const out = await withMigrationLock(conn, async () => { calls.push('work'); return 7; });
    expect(out).toBe(7);
    expect(calls).toEqual(['SELECT pg_advisory_lock($1)', 'work', 'SELECT pg_advisory_unlock($1)', 'release']);
  });

  it('releases the postgres lock when the work throws', async () => {
    const calls: string[] = [];
    const client = { query: async (t: string) => { calls.push(t); }, release: () => { calls.push('release'); } };
    const conn = { postgres: { pool: { connect: async () => client } } } as unknown as DatabaseConnection;
    await expect(withMigrationLock(conn, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(calls.at(-1)).toBe('release');
    expect(calls).toContain('SELECT pg_advisory_unlock($1)');
  });

  it('fails clearly when the mysql lock is not granted', async () => {
    const conn = { mysql: { pool: { getConnection: async () => ({ query: async () => [[{ got: 0 }]], release: () => {} }) } } } as unknown as DatabaseConnection;
    await expect(withMigrationLock(conn, async () => 1)).rejects.toThrow(/migration lock/);
  });

  it('just runs the work on sqlite', async () => {
    expect(await withMigrationLock({} as DatabaseConnection, async () => 'ok')).toBe('ok');
  });
});
