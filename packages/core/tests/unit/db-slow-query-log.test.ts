import { describe, expect, it } from 'vitest';
import { instrumentSlowQueries, queryShape, readSlowQueryMs } from '../../src/server/db/slow-query-log.js';

describe('slow query log (DATABASE_LOG_SLOW_MS)', () => {
  it('is off by default and reads a whole number', () => {
    expect(readSlowQueryMs({})).toBe(0);
    expect(readSlowQueryMs({ DATABASE_LOG_SLOW_MS: '250' })).toBe(250);
    expect(() => readSlowQueryMs({ DATABASE_LOG_SLOW_MS: 'abc' })).toThrow(/DATABASE_LOG_SLOW_MS/);
    expect(() => readSlowQueryMs({ DATABASE_LOG_SLOW_MS: '-1' })).toThrow(/DATABASE_LOG_SLOW_MS/);
  });

  it('shape keeps the SQL but drops every literal value', () => {
    const shape = queryShape("SELECT * FROM users WHERE email = 'a@b.com' AND age > 42 AND note = 'it''s'\n  LIMIT 5");
    expect(shape).toBe('SELECT * FROM users WHERE email = ? AND age > ? AND note = ? LIMIT ?');
    expect(shape).not.toContain('a@b.com');
    expect(queryShape('x'.repeat(1000)).length).toBeLessThanOrEqual(300);
  });

  it('logs only queries at or above the limit, with the shape and no bound values', async () => {
    const lines: Array<{ ms: number; shape: string }> = [];
    let wait = 0;
    const pool = {
      query: async (_text: unknown, _params?: unknown[]) => {
        await new Promise((r) => setTimeout(r, wait));
        return { rows: [] };
      },
    };
    instrumentSlowQueries(pool, 30, (e) => lines.push(e));
    wait = 0;
    await pool.query('SELECT 1', []);
    expect(lines).toHaveLength(0);
    wait = 60;
    await pool.query({ text: 'SELECT * FROM users WHERE password = $1' }, ['S3cretValue']);
    expect(lines).toHaveLength(1);
    expect(lines[0].shape).toBe('SELECT * FROM users WHERE password = $1');
    expect(lines[0].ms).toBeGreaterThanOrEqual(30);
    expect(JSON.stringify(lines)).not.toContain('S3cretValue');
  });

  it('does nothing when the limit is 0', async () => {
    const pool = { query: async () => ({ rows: [] }) };
    const before = pool.query;
    instrumentSlowQueries(pool, 0, () => { throw new Error('should not log'); });
    expect(pool.query).toBe(before);
  });
});
