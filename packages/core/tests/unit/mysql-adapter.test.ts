import { describe, expect, it } from 'vitest';
import { detectDatabaseDialect } from '../../src/server/db/client.js';
import { createMysqlDatabase, validateMysqlUrl } from '../../src/server/db/mysql-client.js';
import { mySiteSettings } from '../../src/server/db/mysql-schema.js';

describe('F11: MySQL / MariaDB adapter', () => {
  it('detects mysql from DATABASE_CLIENT and mysql:// or mariadb:// URLs', () => {
    expect(detectDatabaseDialect({ DATABASE_CLIENT: 'mysql' })).toBe('mysql');
    expect(detectDatabaseDialect({ DATABASE_URL: 'mysql://u:p@db:3306/mayo' })).toBe('mysql');
    expect(detectDatabaseDialect({ DATABASE_URL: 'mariadb://u:p@db/mayo' })).toBe('mysql');
    expect(detectDatabaseDialect({ DATABASE_URL: 'postgres://u:p@db/mayo' })).toBe('postgres');
  });

  it('validates MySQL URLs', () => {
    expect(validateMysqlUrl('mysql://u:p@localhost:3306/mayo').hostname).toBe('localhost');
    expect(() => validateMysqlUrl('postgres://localhost/mayo')).toThrow('mysql://');
    expect(() => validateMysqlUrl('mysql://localhost')).toThrow('name a database');
    expect(() => validateMysqlUrl('nope')).toThrow('not a valid MySQL');
  });

  it('maps onConflictDoNothing / onConflictDoUpdate onto ON DUPLICATE KEY UPDATE', async () => {
    const conn = createMysqlDatabase('mysql://u:p@127.0.0.1:1/mayo'); // never connects: only builds SQL
    try {
      type Upsert = { onConflictDoNothing: () => { toSQL: () => { sql: string } }; onConflictDoUpdate: (c: unknown) => { toSQL: () => { sql: string } } };
      const insert = () => conn.db.insert(mySiteSettings).values({ key: 'k', value: 'v' }) as unknown as Upsert;

      expect(insert().onConflictDoNothing().toSQL().sql).toMatch(
        /on duplicate key update `key` = `site_settings`.`key`$/
      );
      expect(insert().onConflictDoUpdate({ target: mySiteSettings.key, set: { value: 'w' } }).toSQL().sql).toMatch(
        /on duplicate key update `value` = \?$/
      );
      expect(() => insert().onConflictDoUpdate({ target: mySiteSettings.key, set: { value: 'w' }, setWhere: mySiteSettings.key })).toThrow(
        /not supported on MySQL/
      );
    } finally {
      await conn.close();
    }
  });
});
