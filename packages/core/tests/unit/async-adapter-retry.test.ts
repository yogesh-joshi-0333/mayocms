import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execTransaction, isRetryableTxnError, DbError } from '../../src/server/db/async-adapter';

function fakePg(failures: number, code: string) {
  let calls = 0;
  return {
    get calls() { return calls; },
    transaction: async (cb: (tx: unknown) => Promise<string>) => {
      calls++;
      if (calls <= failures) throw Object.assign(new Error('x'), { code });
      return cb({});
    },
  };
}

describe('txn retry', () => {
  it('detects pg/mysql deadlock codes', () => {
    expect(isRetryableTxnError({ code: '40001' })).toBe(true);
    expect(isRetryableTxnError({ code: '40P01' })).toBe(true);
    expect(isRetryableTxnError({ errno: 1213 })).toBe(true);
    expect(isRetryableTxnError({ cause: { code: '40001' } })).toBe(true);
    expect(isRetryableTxnError(new Error('nope'))).toBe(false);
  });
  it('retries then succeeds', async () => {
    const db = fakePg(2, '40001');
    expect(await execTransaction(db as never, async () => 'ok')).toBe('ok');
    expect(db.calls).toBe(3);
  });
  it('gives up after 3 retries with typed error', async () => {
    const db = fakePg(99, '40P01');
    await expect(execTransaction(db as never, async () => 'ok')).rejects.toMatchObject({ code: 'DB_TXN_RETRY_EXHAUSTED' });
    expect(db.calls).toBe(4);
  });
  it('does not retry other errors', async () => {
    const db = fakePg(1, '23505');
    await expect(execTransaction(db as never, async () => 'ok')).rejects.toMatchObject({ code: '23505' });
    expect(db.calls).toBe(1);
  });
  it('unsupported handle throws DB_DIALECT_UNSUPPORTED', async () => {
    await expect(execTransaction({} as never, async () => 1)).rejects.toBeInstanceOf(DbError);
    await expect(execTransaction({} as never, async () => 1)).rejects.toMatchObject({ code: 'DB_DIALECT_UNSUPPORTED' });
  });
});

describe('raw sync query ratchet', () => {
  it('raw .get()/.all()/.run() outside the adapter never exceeds baseline', () => {
    const BASELINE = 7; // measured baseline (raw better-sqlite3 probes in backup/search/batches + doc mentions); must only go down, target 0
    const root = join(__dirname, '../../src');
    let count = 0;
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) { if (f !== 'migrations') walk(p); continue; }
        if (!p.endsWith('.ts') || p.endsWith('async-adapter.ts')) continue;
        for (const line of readFileSync(p, 'utf8').split('\n')) {
          if (/\.(get|all|run)\(\)/.test(line) && !/^\s*(\/\/|\*)/.test(line) && !/exec(Get|All|Run)/.test(line)) count++;
        }
      }
    };
    walk(root);
    expect(count).toBeLessThanOrEqual(BASELINE);
  });
});
