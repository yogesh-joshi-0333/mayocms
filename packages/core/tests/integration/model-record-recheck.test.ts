import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { createApp } from '../../src/server/app.js';
import { closeDatabase, getDatabase } from '../../src/server/db/client.js';
import { resetRateLimiters } from '../../src/server/middleware/rate-limit.js';
import { createRecord, deleteRecord, getRecord, updateRecord } from '../../src/server/services/schema/model-service.js';
import { testDialect } from '../helpers/dialect.js';

/** Runs `between` right after the first "read the record" query of a write: the moment another request can slip in. */
function slipIn(conn: ReturnType<typeof getDatabase>, between: () => void): ReturnType<typeof getDatabase> {
  let fired = false;
  const sqlite = conn.sqlite!;
  const wrapped = new Proxy(sqlite, {
    get(target, prop) {
      if (prop !== 'prepare') {
        const value = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return (text: string) => {
        const statement = target.prepare(text);
        if (fired || !/^SELECT \* FROM "m_\w+" WHERE id = \?$/.test(text)) return statement;
        return new Proxy(statement, {
          get(st, name) {
            if (name === 'all') {
              return (...args: unknown[]) => {
                const rows = (st.all as (...a: unknown[]) => unknown)(...args);
                fired = true;
                between();
                return rows;
              };
            }
            const value = (st as unknown as Record<string | symbol, unknown>)[name];
            return typeof value === 'function' ? value.bind(st) : value;
          },
        });
      };
    },
  });
  return { ...conn, sqlite: wrapped } as ReturnType<typeof getDatabase>;
}

// A record is checked (owner, status), then written. Another request can change it in between: the write looks again.
describe.skipIf(testDialect !== 'sqlite')('model records are checked again when they are written', () => {
  let site: string;
  let server: Server;
  const prev = { site: process.env.MAYO_SITE_DIR, db: process.env.DATABASE_PATH };
  const writer = { id: 'writer-1', roleId: 'contributor', permissions: [] as string[] };

  beforeAll(async () => {
    site = mkdtempSync(join(tmpdir(), 'mayo-recheck-'));
    process.env.MAYO_SITE_DIR = site;
    process.env.DATABASE_PATH = join(site, 'data', 'mayo.db');
    resetRateLimiters();
    const app = await createApp({ logger: pino({ level: 'silent' }) });
    server = app.listen(0);
    await new Promise<void>((r) => server.once('listening', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: unknown, cookie = '') =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
    await post('/api/v1/setup/install', { siteTitle: 'R', tagline: 't', adminUsername: 'admin', adminEmail: 'admin@example.com', adminPassword: 'SuperSecret123!', databaseType: 'sqlite', branding: { brandName: 'Mayo', primaryColor: '#2563eb' } });
    const login = await post('/api/v1/auth/login', { email: 'admin@example.com', password: 'SuperSecret123!' });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const made = await post('/api/v1/schema/models', { slug: 'note', label: 'Notes', ownerOnly: true, publishable: true, fields: [{ name: 'title', label: 'Title', type: 'text' }] }, cookie);
    expect(made.status, await made.clone().text()).toBeLessThan(300);
  }, 120_000);

  afterAll(async () => {
    server?.close();
    closeDatabase();
    process.env.MAYO_SITE_DIR = prev.site;
    if (prev.db === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prev.db;
    rmSync(site, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('a writer who may not publish cannot change a record that was published while the write was on its way', async () => {
    const conn = getDatabase();
    const note = await createRecord(conn, 'note', { title: 'draft', status: 'draft' }, { owner: writer.id, canPublish: true });
    const raced = slipIn(conn, () => conn.sqlite!.prepare(`UPDATE "m_note" SET status = 'published' WHERE id = ?`).run(note.id));
    const out = await updateRecord(raced, 'note', note.id, { title: 'changed', status: 'draft' }, { actor: writer, canPublish: false });
    expect(out).toBeNull();
    const now = await getRecord(conn, 'note', note.id);
    expect(now).toMatchObject({ title: 'draft', status: 'published' });
  });

  it('a delete is refused when the record no longer belongs to the writer', async () => {
    const conn = getDatabase();
    const note = await createRecord(conn, 'note', { title: 'mine', status: 'draft' }, { owner: writer.id, canPublish: true });
    const raced = slipIn(conn, () => conn.sqlite!.prepare(`UPDATE "m_note" SET owner_id = 'someone-else' WHERE id = ?`).run(note.id));
    expect(await deleteRecord(raced, 'note', note.id, { actor: writer })).toBe(false);
    expect(await getRecord(conn, 'note', note.id)).not.toBeNull();
  });
});
