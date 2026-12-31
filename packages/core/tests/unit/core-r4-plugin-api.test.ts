import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '../../src/server/db/client.js';
import { runDialectMigrations } from '../../src/server/db/migrate.js';
import {
  createModel,
  createRecord,
  getModel,
  getRecord,
  listModelSnapshots,
  rollbackModelChange,
  updateModel,
} from '../../src/server/services/schema/model-service.js';
import { applyFields, ListQueryError, parseListQuery } from '../../src/server/http/list-query.js';
import { claimPluginPage, releasePluginPages } from '../../src/server/services/plugins/plugin-pages.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');

// Round 4: task 149 model snapshots/rollback + safe type conversion,
// task 140 shared list contract, task 147 plugin page shape collision.
describe('core round 4 plugin/API', () => {
  let dir: string;
  const prevSite = process.env.MAYO_SITE_DIR;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r4-'));
    process.env.MAYO_SITE_DIR = dir;
  });
  afterEach(() => {
    releasePluginPages('r4-a');
    releasePluginPages('r4-b');
    if (prevSite === undefined) delete process.env.MAYO_SITE_DIR;
    else process.env.MAYO_SITE_DIR = prevSite;
    rmSync(dir, { recursive: true, force: true });
  });

  it('parseListQuery: fields, -sort, unknown sort/field are 422 details', () => {
    const q = parseListQuery(
      { page: '2', perPage: '10', sort: '-createdAt', fields: 'name,email' },
      { sorts: ['createdAt', 'name'], defaultSort: 'createdAt', fields: ['id', 'name', 'email'] }
    );
    expect(q).toMatchObject({ page: 2, limit: 10, offset: 10, sort: 'createdAt', order: 'desc', fields: ['id', 'name', 'email'] });
    expect(applyFields([{ id: '1', name: 'A', email: 'a@x.io', secret: 'no' }], q.fields)).toEqual([{ id: '1', name: 'A', email: 'a@x.io' }]);
    expect(() => parseListQuery({ sort: 'password' }, { sorts: ['name'], defaultSort: 'name' })).toThrow(ListQueryError);
    expect(() => parseListQuery({ fields: 'password' }, { sorts: ['name'], defaultSort: 'name', fields: ['id', 'name'] })).toThrow(/Unknown field/);
  });

  it('a plugin page cannot claim the same shape as another plugin (task 147)', () => {
    expect(claimPluginPage('/courses/:slug', 'r4-a')).toBeNull();
    expect(claimPluginPage('/courses/:id', 'r4-b')).toMatch(/same shape/);
    expect(claimPluginPage('/courses', 'r4-b')).toBeNull();
  });

  it.skipIf(!onSqlite)('model snapshot rollback restores definition and rows; conversion refuses bad rows (task 149)', async () => {
    const conn = createDatabase(join(dir, 'a.db'));
    await runDialectMigrations(conn, { sqlite: MIGRATIONS });
    const model = await createModel(conn, {
      slug: 'product',
      label: 'Products',
      publicRead: false,
      fields: [
        { name: 'title', label: 'Title', type: 'text' },
        { name: 'price', label: 'Price', type: 'text' },
      ],
    });
    const record = await createRecord(conn, 'product', { title: 'Widget', price: '12.5' });

    // Incompatible conversion refuses with the row id, nothing changed.
    const bad = {
      slug: 'product',
      label: 'Products',
      publicRead: false,
      fields: model.fields.map((f) => (f.name === 'title' ? { ...f, type: 'number' as const } : f)),
    };
    await expect(updateModel(conn, 'product', bad, { confirm: true })).rejects.toMatchObject({ code: 'TYPE_CONVERSION_INCOMPATIBLE' });
    expect((await getModel(conn, 'product'))?.fields.find((f) => f.name === 'title')?.type).toBe('text');

    // Safe conversion text -> number, snapshot taken, then rollback restores both.
    const converted = {
      slug: 'product',
      label: 'Products',
      publicRead: false,
      fields: model.fields.map((f) => (f.name === 'price' ? { ...f, type: 'number' as const } : f)),
    };
    const result = await updateModel(conn, 'product', converted, { confirm: true });
    expect(result.changeId).toBeTruthy();
    expect((await getRecord(conn, 'product', record.id))?.price).toBe(12.5);
    const snapshots = await listModelSnapshots(conn, 'product');
    expect(snapshots.some((s) => s.id === result.changeId && s.restorable && s.rowCount === 1)).toBe(true);

    await expect(rollbackModelChange(conn, result.changeId!, {})).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    const rolled = await rollbackModelChange(conn, result.changeId!, { confirm: true });
    expect(rolled.restoredRows).toBe(1);
    expect((await getModel(conn, 'product'))?.fields.find((f) => f.name === 'price')?.type).toBe('text');
    expect((await getRecord(conn, 'product', record.id))?.price).toBe('12.5');
    await expect(rollbackModelChange(conn, result.changeId!, { confirm: true })).rejects.toMatchObject({ code: 'ALREADY_ROLLED_BACK' });
    conn.close();
  });
});
