import { describe, expect, it } from 'vitest';
import { validatePostgresUrl } from '../../src/server/db/postgres-client.js';
import { validateMysqlUrl } from '../../src/server/db/mysql-client.js';

const SECRET = 'S3cretPassw0rd!x';

function message(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return '';
}

describe('connection URL errors never contain the password', () => {
  it('PostgreSQL: wrong scheme and broken URL', () => {
    const wrong = message(() => validatePostgresUrl(`mysql://user:${SECRET}@db.example.com/mayo`));
    const broken = message(() => validatePostgresUrl(`postgres://user:${SECRET}@[bad host/mayo`));
    expect(wrong).not.toBe('');
    expect(broken).not.toBe('');
    expect(wrong).not.toContain(SECRET);
    expect(broken).not.toContain(SECRET);
  });

  it('MySQL: wrong scheme, broken URL and missing database name', () => {
    const wrong = message(() => validateMysqlUrl(`postgres://user:${SECRET}@db.example.com/mayo`));
    const broken = message(() => validateMysqlUrl(`mysql://user:${SECRET}@[bad host/mayo`));
    const noDb = message(() => validateMysqlUrl(`mysql://user:${SECRET}@db.example.com`));
    for (const m of [wrong, broken, noDb]) {
      expect(m).not.toBe('');
      expect(m).not.toContain(SECRET);
    }
  });
});
