import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase, requireSqlite, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { PluginManifestSchema, type PluginManifest } from '../../src/server/services/plugins/plugin-loader.js';
import {
  assertPluginMigrationsConfirmed,
  deletePluginMigrations,
  pluginMigrationState,
  runPluginMigrations,
} from '../../src/server/services/plugins/plugin-migrations.js';
import { buildOpenApi, extractZodObjectSchemas } from '../../src/server/http/openapi.js';
import { checkDatabase } from '../../src/server/services/db/db-check.js';
import { onSqlite } from '../helpers/dialect.js';

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'src', 'server', 'db', 'migrations');
const manifest = (migrations: PluginManifest['migrations']): PluginManifest =>
  PluginManifestSchema.parse({ slug: 'demo', name: 'Demo', version: '1.0.0', migrations });

describe.skipIf(!onSqlite)('plugin migration ledger (135b)', () => {
  let dir: string;
  let conn: DatabaseConnection;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-r3-'));
    conn = createDatabase(join(dir, 'mayo.db'));
    runMigrations(conn.db, MIGRATIONS);
  });
  afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('manifest refuses duplicate or malformed step ids', () => {
    expect(PluginManifestSchema.safeParse({ slug: 'x', name: 'X', version: '1', migrations: [{ id: 'a' }, { id: 'a' }] }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ slug: 'x', name: 'X', version: '1', migrations: [{ id: 'Bad Id!' }] }).success).toBe(false);
    expect(PluginManifestSchema.safeParse({ slug: 'x', name: 'X', version: '1', migrations: [{ id: 'ok-step_1' }] }).success).toBe(true);
  });

  it('records steps only after success and never re-runs them', async () => {
    const m = manifest([{ id: 'one' }, { id: 'two', destructive: true }]);
    await expect(assertPluginMigrationsConfirmed(conn.db, m, false)).rejects.toMatchObject({ code: 'PLUGIN_MIGRATION_CONFIRM_REQUIRED' });
    const ran: string[] = [];
    const first = await runPluginMigrations(conn.db, m, async (s) => {
      ran.push(s.id);
      return s.id === 'two' ? 'boom' : null;
    });
    expect(first).toEqual({ applied: ['one'], failed: "migration step 'two': boom" });
    const second = await runPluginMigrations(conn.db, m, async (s) => {
      ran.push(s.id);
      return null;
    });
    expect(second.applied).toEqual(['two']);
    expect(ran).toEqual(['one', 'two', 'two']);
    expect((await pluginMigrationState(conn.db, m)).pending).toEqual([]);
    expect(await deletePluginMigrations(conn.db, 'demo')).toBe(2);
  });

  it('refuses drift: an applied step whose declaration changed', async () => {
    await runPluginMigrations(conn.db, manifest([{ id: 'one', description: 'First' }]), async () => null);
    await expect(pluginMigrationState(conn.db, manifest([{ id: 'one', description: 'Changed' }]))).rejects.toMatchObject({
      code: 'PLUGIN_MIGRATION_DRIFT',
    });
    await expect(pluginMigrationState(conn.db, manifest([{ id: 'one', description: 'First', destructive: true }]))).rejects.toMatchObject({
      code: 'PLUGIN_MIGRATION_DRIFT',
    });
  });

  it('db:check is clean on a fresh database and names orphan rows', async () => {
    const clean = await checkDatabase(conn);
    expect(clean).toMatchObject({ ok: true, integrityCheck: 'ok', foreignKeyViolations: 0, orphans: [], skipped: [] });
    const raw = requireSqlite(conn);
    raw.pragma('foreign_keys = OFF');
    raw.prepare("INSERT INTO comments (id, post_id, author_name, author_email, content, status, created_at) VALUES ('c1', 'missing-post', 'A', 'a@x.test', 'hi', 'approved', '2026-01-01')").run();
    const dirty = await checkDatabase(conn);
    expect(dirty.ok).toBe(false);
    expect(dirty.orphans).toContainEqual({ relation: 'comments.post_id -> posts.id', count: 1 });
  });
});

describe('OpenAPI field schemas from zod declarations', () => {
  it('extracts types, required, enum, nesting and derived schemas', () => {
    const src = `
      const CreateSchema = z.object({
        title: z.string().trim().min(1).max(200),
        count: z.coerce.number().int().optional(),
        kind: z.enum(['a', 'b']).default('a'),
        email: z.string().email().nullable(),
        tags: z.array(z.string()).optional(),
        meta: z.object({ flag: z.boolean() }).optional(),
      });
      const UpdateSchema = CreateSchema.partial().extend({ note: z.string().optional() });
      const PickedSchema = CreateSchema.pick({ title: true });
    `;
    const schemas = extractZodObjectSchemas(src);
    const create = schemas.get('CreateSchema') as { properties: Record<string, unknown>; required: string[] };
    expect(create.required).toEqual(['title', 'email']);
    expect(create.properties.title).toEqual({ type: 'string', maxLength: 200 });
    expect(create.properties.count).toEqual({ type: 'integer' });
    expect(create.properties.kind).toEqual({ type: 'string', enum: ['a', 'b'] });
    expect(create.properties.email).toEqual({ type: ['string', 'null'], format: 'email' });
    expect(create.properties.tags).toEqual({ type: 'array', items: { type: 'string' } });
    const update = schemas.get('UpdateSchema') as { properties: Record<string, unknown>; required?: string[] };
    expect(update.required).toBeUndefined();
    expect(Object.keys(update.properties)).toContain('note');
    expect(Object.keys((schemas.get('PickedSchema') as { properties: object }).properties)).toEqual(['title']);
  });

  it('the built document carries envelope components and real body/query fields', () => {
    const doc = buildOpenApi() as unknown as {
      components: { schemas: Record<string, unknown> };
      paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: { properties?: Record<string, unknown> } }> }; parameters?: Array<{ name: string; in: string }> }>>;
    };
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(['Envelope', 'ErrorEnvelope', 'Meta', 'Pagination']));
    const login = doc.paths['/api/v1/auth/login']!.post!;
    expect(Object.keys(login.requestBody!.content['application/json']!.schema.properties ?? {})).toEqual(expect.arrayContaining(['email', 'password']));
    const withQuery = Object.values(doc.paths).flatMap((m) => Object.values(m)).filter((op) => op.parameters?.some((p) => p.in === 'query'));
    expect(withQuery.length).toBeGreaterThan(0);
  });
});
