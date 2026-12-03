/**
 * @module services/schema/model-service.ts
 * @description Model Builder: model definitions (stored in `mayo_models`), real per-model tables
 * changed through generated DDL (each change recorded with its SHA-256 in `mayo_model_changes`),
 * per-model RBAC permissions, and record CRUD with server-side validation.
 *
 * Both bookkeeping tables are created at runtime (like `mayo_site_migrations`), so no core
 * migration is needed. All raw SQL takes identifiers from validated names only and values as parameters.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool as MysqlPool, PoolConnection as MysqlConnection } from 'mysql2/promise';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { DatabaseConnection } from '../../db/client.js';
import { execTransaction, waitForForeignSqliteTx } from '../../db/async-adapter.js';
import { createDatabaseBackup, getBackupsDir } from '../db/backup-service.js';
import { sanitizePluginHtml } from '../content/html-sanitizer.js';
import { SchemaError } from './schema-service.js';
import {
  dialectDdl,
  joinTableName,
  ModelInputSchema,
  planModelChange,
  tableName,
  type DestructiveChange,
  type ModelDefinition,
  type ModelField,
  type ModelInput,
  WP_RESERVED_SLUGS,
} from './model-ddl.js';

export * from './model-ddl.js';

type Row = Record<string, unknown>;
export interface Sql {
  all(text: string, params?: unknown[]): Promise<Row[]>;
  run(text: string, params?: unknown[]): Promise<void>;
}

export type ModelAction = 'read' | 'create' | 'update' | 'delete';
export const MODEL_ACTIONS: ModelAction[] = ['read', 'create', 'update', 'delete'];
export const modelPermission = (slug: string, action: ModelAction) => `model:${slug}:${action}`;

export interface ModelActor {
  roleId: string;
  permissions: string[];
}

export function canAccessModel(model: ModelDefinition, actor: ModelActor | null | undefined, action: ModelAction): boolean {
  if (action === 'read' && model.publicRead) return true;
  if (!actor) return false;
  return actor.roleId === 'super-admin' || actor.permissions.includes(modelPermission(model.slug, action));
}

// ---------------------------------------------------------------------------------------------
// Raw SQL on any engine. SQL is written with `?` placeholders; PostgreSQL gets `$n`.

function sqliteSql(conn: DatabaseConnection): Sql {
  const db = conn.sqlite!;
  return {
    async all(text, params = []) {
      await waitForForeignSqliteTx();
      return db.prepare(text).all(...params) as Row[];
    },
    async run(text, params = []) {
      await waitForForeignSqliteTx();
      db.prepare(text).run(...params);
    },
  };
}

function pgSql(client: Pick<Pool, 'query'>): Sql {
  const numbered = (text: string) => {
    let i = 0;
    return text.replace(/\?/g, () => `$${++i}`);
  };
  return {
    async all(text, params = []) {
      return (await client.query(numbered(text), params)).rows as Row[];
    },
    async run(text, params = []) {
      await client.query(numbered(text), params);
    },
  };
}

function mysqlSql(client: Pick<MysqlPool, 'query'>): Sql {
  return {
    async all(text, params = []) {
      return (await client.query(text, params))[0] as Row[];
    },
    async run(text, params = []) {
      await client.query(text, params);
    },
  };
}

export function sqlFor(conn: DatabaseConnection): Sql {
  if (conn.sqlite) return sqliteSql(conn);
  if (conn.mysql) return mysqlSql(conn.mysql.pool);
  return pgSql(conn.postgres!.pool as unknown as Pool);
}

async function inTransaction<T>(conn: DatabaseConnection, fn: (sql: Sql) => Promise<T>): Promise<T> {
  if (conn.sqlite) return execTransaction(conn.db, () => fn(sqliteSql(conn)));
  if (conn.mysql) {
    const client: MysqlConnection = await conn.mysql.pool.getConnection();
    try {
      await client.beginTransaction();
      const result = await fn(mysqlSql(client));
      await client.commit();
      return result;
    } catch (err) {
      await client.rollback().catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  const client: PoolClient = await (conn.postgres!.pool as unknown as Pool).connect();
  try {
    await client.query('BEGIN');
    const result = await fn(pgSql(client));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const ready = new WeakSet<DatabaseConnection>();
async function ensureTables(conn: DatabaseConnection): Promise<Sql> {
  const sql = sqlFor(conn);
  if (!ready.has(conn)) {
    // VARCHAR keys: MySQL cannot use TEXT as a primary key (SQLite and PostgreSQL accept either).
    await sql.run('CREATE TABLE IF NOT EXISTS mayo_models (slug VARCHAR(255) PRIMARY KEY, definition TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)');
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_model_changes (id VARCHAR(255) PRIMARY KEY, model TEXT NOT NULL, statements TEXT NOT NULL, hash TEXT NOT NULL, backup TEXT, applied_by TEXT, applied_at TEXT NOT NULL)'
    );
    ready.add(conn);
  }
  return sql;
}

// ---------------------------------------------------------------------------------------------
// Definitions

function parseInput(input: unknown): ModelDefinition {
  const parsed = ModelInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new SchemaError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message ?? 'Invalid model.',
      400,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  const m = parsed.data;
  return {
    slug: m.slug,
    label: m.label,
    publicRead: m.publicRead,
    fields: m.fields.map((f) => {
      const { id, ...rest } = f;
      return { id: id ?? randomUUID(), ...rest };
    }),
  };
}

export async function listModels(conn: DatabaseConnection): Promise<ModelDefinition[]> {
  const sql = await ensureTables(conn);
  const rows = await sql.all('SELECT definition FROM mayo_models ORDER BY slug');
  return rows.map((r) => JSON.parse(String(r.definition)) as ModelDefinition);
}

export async function getModel(conn: DatabaseConnection, slug: string): Promise<ModelDefinition | null> {
  if (typeof slug !== 'string' || slug.length > 64) return null;
  const sql = await ensureTables(conn);
  const [row] = await sql.all('SELECT definition FROM mayo_models WHERE slug = ?', [slug]);
  return row ? (JSON.parse(String(row.definition)) as ModelDefinition) : null;
}

async function requireModel(conn: DatabaseConnection, slug: string): Promise<ModelDefinition> {
  const model = await getModel(conn, slug);
  if (!model) throw new SchemaError('MODEL_NOT_FOUND', `Model '${slug}' not found.`, 404);
  return model;
}

export async function countRows(conn: DatabaseConnection, slug: string): Promise<number> {
  const [row] = await sqlFor(conn).all(`SELECT COUNT(*) AS n FROM ${dialectDdl(conn.dialect).quote(tableName(slug))}`);
  return Number(row?.n ?? 0);
}

export interface ChangeImpact {
  description: string;
  rowsAffected: number;
}

async function measureImpact(conn: DatabaseConnection, changes: DestructiveChange[]): Promise<ChangeImpact[]> {
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const out: ChangeImpact[] = [];
  for (const c of changes) {
    const query =
      c.joinTable
        ? `SELECT COUNT(*) AS n FROM ${quote(c.joinTable)}`
        : c.column && c.kind === 'removeField'
          ? `SELECT COUNT(*) AS n FROM ${quote(c.table)} WHERE ${quote(c.column)} IS NOT NULL`
          : `SELECT COUNT(*) AS n FROM ${quote(c.table)}`;
    const [row] = await sql.all(query);
    out.push({ description: c.description, rowsAffected: Number(row?.n ?? 0) });
  }
  return out;
}

/** Backs up before a destructive change: full SQLite backup, or a JSON copy of the model's tables on PostgreSQL/MySQL. */
async function backupBefore(conn: DatabaseConnection, model: ModelDefinition): Promise<string> {
  if (conn.sqlite) {
    return (await createDatabaseBackup({ sqlite: conn.sqlite, prefix: `mayo-before-model-${model.slug.replace(/_/g, '-')}` })).fileName;
  }
  // shortcut: PostgreSQL/MySQL have no full-database backup service yet; this copies only the model's own tables.
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const tables: Record<string, Row[]> = { [tableName(model.slug)]: await sql.all(`SELECT * FROM ${quote(tableName(model.slug))}`) };
  for (const f of model.fields) {
    if (f.type === 'manyToMany') {
      const t = joinTableName(model.slug, f.name);
      tables[t] = await sql.all(`SELECT * FROM ${quote(t)}`);
    }
  }
  const dir = getBackupsDir();
  mkdirSync(dir, { recursive: true });
  const fileName = `mayo-before-model-${model.slug.replace(/_/g, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(join(dir, fileName), JSON.stringify({ model, tables }, null, 2), 'utf8');
  return fileName;
}

export interface ModelChangeResult {
  model: ModelDefinition | null;
  statements: string[];
  backup: string | null;
}

async function applyChange(
  conn: DatabaseConnection,
  prev: ModelDefinition | null,
  next: ModelDefinition | null,
  opts: { confirm?: boolean; actor?: string },
  extra?: (sql: Sql) => Promise<void>
): Promise<ModelChangeResult> {
  let plan;
  try {
    plan = planModelChange(prev, next, conn.dialect);
  } catch (err) {
    throw new SchemaError('UNSUPPORTED_CHANGE', err instanceof Error ? err.message : String(err), 400);
  }
  let backup: string | null = null;
  if (plan.destructive.length > 0) {
    if (!opts.confirm) {
      const impact = await measureImpact(conn, plan.destructive);
      throw new SchemaError(
        'CONFIRMATION_REQUIRED',
        'This change can delete or move data. Review the impact and confirm; a backup is taken first.',
        409,
        { impact, statements: plan.statements }
      );
    }
    backup = await backupBefore(conn, prev!);
  }

  await refuseDuplicates(conn, prev, next);

  // MySQL commits every DDL statement on its own, so there the DDL runs first and the definition
  // is only written after all of it succeeded. Elsewhere DDL and definition share one transaction.
  const ddlInTransaction = conn.dialect !== 'mysql';
  if (!ddlInTransaction) {
    let applied = 0;
    try {
      for (const statement of plan.statements) {
        await sqlFor(conn).run(statement);
        applied += 1;
      }
    } catch (err) {
      const state =
        applied === 0
          ? 'nothing was changed'
          : `MySQL had already applied ${applied} of ${plan.statements.length} statements (it cannot roll back schema changes); ` +
            `the model definition was not changed${backup ? `. Backup: ${backup}` : ''}`;
      throw new SchemaError('SCHEMA_CHANGE_FAILED', `The database refused the change, ${state}: ${err instanceof Error ? err.message : String(err)}`, 409, {
        appliedStatements: plan.statements.slice(0, applied),
      });
    }
  }

  const now = new Date().toISOString();
  const run = inTransaction(conn, async (sql) => {
    if (ddlInTransaction) for (const statement of plan.statements) await sql.run(statement);
    if (prev && (!next || prev.slug !== next.slug)) await sql.run('DELETE FROM mayo_models WHERE slug = ?', [prev.slug]);
    if (next) {
      const definition = JSON.stringify(next);
      if (prev && prev.slug === next.slug) {
        await sql.run('UPDATE mayo_models SET definition = ?, updated_at = ? WHERE slug = ?', [definition, now, next.slug]);
      } else {
        await sql.run('INSERT INTO mayo_models (slug, definition, created_at, updated_at) VALUES (?, ?, ?, ?)', [next.slug, definition, now, now]);
      }
    }
    await syncPermissions(sql, prev?.slug ?? null, next?.slug ?? null);
    await extra?.(sql);
    if (plan.statements.length > 0) {
      const text = plan.statements.join(';\n');
      await sql.run(
        'INSERT INTO mayo_model_changes (id, model, statements, hash, backup, applied_by, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [randomUUID(), next?.slug ?? prev!.slug, text, createHash('sha256').update(text).digest('hex'), backup, opts.actor ?? null, now]
      );
    }
  });
  // SQLite/PostgreSQL: one transaction (DDL included), so a refused statement changes nothing.
  await run.catch((err: unknown) => {
    throw new SchemaError(
      'SCHEMA_CHANGE_FAILED',
      ddlInTransaction
        ? `The database refused the change, nothing was changed: ${err instanceof Error ? err.message : String(err)}`
        : `The schema change was applied but saving the model definition failed: ${err instanceof Error ? err.message : String(err)}`,
      409
    );
  });
  return { model: next, statements: plan.statements, backup };
}

/**
 * A new unique index over duplicate values would fail half-way through the change on MySQL
 * (no transactional DDL), so check the data first on every engine.
 */
async function refuseDuplicates(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<void> {
  if (!prev || !next) return;
  const { quote } = dialectDdl(conn.dialect);
  const before = new Map(prev.fields.map((f) => [f.id, f]));
  for (const n of next.fields) {
    const f = before.get(n.id);
    if (!n.unique || !f || f.unique || f.type === 'manyToMany') continue;
    const col = quote(f.name);
    const [dup] = await sqlFor(conn).all(
      `SELECT ${col} AS v FROM ${quote(tableName(prev.slug))} WHERE ${col} IS NOT NULL GROUP BY ${col} HAVING COUNT(*) > 1 LIMIT 1`
    );
    if (dup) {
      throw new SchemaError('SCHEMA_CHANGE_FAILED', `The database refused the change, nothing was changed: field "${n.name}" has duplicate values, so it cannot be unique.`, 409);
    }
  }
}

/** Adds, renames or removes the model's four permissions; new ones go to the super-admin and admin roles. */
async function syncPermissions(sql: Sql, prevSlug: string | null, nextSlug: string | null): Promise<void> {
  if (prevSlug === nextSlug) return;
  // Plain SELECT-then-INSERT (no ON CONFLICT / INSERT IGNORE) so the same SQL runs on every engine;
  // it runs inside the model change's transaction.
  const grant = async (roleId: string, permissionId: string) => {
    const [has] = await sql.all('SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?', [roleId, permissionId]);
    if (!has) await sql.run('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, permissionId]);
  };
  for (const action of MODEL_ACTIONS) {
    if (nextSlug) {
      const id = modelPermission(nextSlug, action);
      const [exists] = await sql.all('SELECT 1 AS x FROM permissions WHERE id = ?', [id]);
      if (!exists) {
        await sql.run('INSERT INTO permissions (id, description) VALUES (?, ?)', [
          id,
          `${action[0]!.toUpperCase()}${action.slice(1)} records of the "${nextSlug}" model`,
        ]);
      }
      const roles = prevSlug
        ? await sql.all('SELECT role_id AS id FROM role_permissions WHERE permission_id = ?', [modelPermission(prevSlug, action)])
        : await sql.all("SELECT id FROM roles WHERE id IN ('super-admin', 'admin')");
      for (const role of roles) await grant(String(role.id), id);
    }
    if (prevSlug) {
      await sql.run('DELETE FROM role_permissions WHERE permission_id = ?', [modelPermission(prevSlug, action)]);
      await sql.run('DELETE FROM permissions WHERE id = ?', [modelPermission(prevSlug, action)]);
    }
  }
}

async function checkTargets(conn: DatabaseConnection, model: ModelDefinition, selfSlugs: string[]): Promise<void> {
  for (const f of model.fields) {
    if (!f.target || selfSlugs.includes(f.target)) continue;
    if (!(await getModel(conn, f.target))) {
      throw new SchemaError('VALIDATION_ERROR', `Relation "${f.name}" points to unknown model '${f.target}'.`, 400);
    }
  }
}

function refuseWpSlug(slug: string): void {
  if (WP_RESERVED_SLUGS.has(slug)) {
    throw new SchemaError('VALIDATION_ERROR', `'${slug}' is a WordPress REST API name (/wp-json/wp/v2/${slug}). Pick another model slug.`, 400);
  }
}

/** Code-owned models (from the site's `models/` folder) change only through their file. */
function refuseCodeOwned(prev: ModelDefinition, file: string | undefined): void {
  if (prev.file && !file) {
    throw new SchemaError('CODE_OWNED', `Model '${prev.slug}' is defined in ${prev.file}. Edit that file instead.`, 409);
  }
}

/** `file` marks a code-owned model (set by the models/ folder sync only). */
export async function createModel(conn: DatabaseConnection, input: ModelInput | unknown, opts: { actor?: string; file?: string } = {}): Promise<ModelDefinition> {
  const model = parseInput(input);
  refuseWpSlug(model.slug);
  if (opts.file) model.file = opts.file;
  if (await getModel(conn, model.slug)) throw new SchemaError('MODEL_ALREADY_EXISTS', `Model '${model.slug}' already exists.`, 409);
  await checkTargets(conn, model, [model.slug]);
  await applyChange(conn, null, model, opts);
  return model;
}

/**
 * Replaces a model's definition. Fields keep their `id`; a new `name` for an existing id is a rename,
 * a missing id is a removal. Renames and removals need `confirm: true` (and take a backup first).
 */
export async function updateModel(
  conn: DatabaseConnection,
  slug: string,
  input: ModelInput | unknown,
  opts: { confirm?: boolean; actor?: string; file?: string } = {}
): Promise<ModelChangeResult> {
  const prev = await requireModel(conn, slug);
  refuseCodeOwned(prev, opts.file);
  const next = parseInput(input);
  if (opts.file) next.file = opts.file;
  const known = new Set(prev.fields.map((f) => f.id));
  const unknownId = (input as { fields?: Array<{ id?: string }> }).fields?.find((f) => f.id && !known.has(f.id));
  if (unknownId) throw new SchemaError('VALIDATION_ERROR', `Unknown field id '${unknownId.id}'. Leave id out for new fields.`, 400);

  const renamed = prev.slug !== next.slug;
  if (renamed) refuseWpSlug(next.slug);
  if (renamed && (await getModel(conn, next.slug))) throw new SchemaError('MODEL_ALREADY_EXISTS', `Model '${next.slug}' already exists.`, 409);
  if (renamed) for (const f of next.fields) if (f.target === prev.slug) f.target = next.slug;
  await checkTargets(conn, next, [prev.slug, next.slug]);

  const others = renamed ? (await listModels(conn)).filter((m) => m.slug !== prev.slug && m.fields.some((f) => f.target === prev.slug)) : [];
  return applyChange(conn, prev, next, opts, async (sql) => {
    // Relations in other models follow the rename (the database already moved their foreign keys).
    for (const other of others) {
      for (const f of other.fields) if (f.target === prev.slug) f.target = next.slug;
      await sql.run('UPDATE mayo_models SET definition = ? WHERE slug = ?', [JSON.stringify(other), other.slug]);
    }
  });
}

export async function deleteModel(
  conn: DatabaseConnection,
  slug: string,
  opts: { confirm?: boolean; actor?: string; file?: string } = {}
): Promise<ModelChangeResult> {
  const prev = await requireModel(conn, slug);
  refuseCodeOwned(prev, opts.file);
  const users = (await listModels(conn)).filter((m) => m.slug !== slug && m.fields.some((f) => f.target === slug));
  if (users.length > 0) {
    throw new SchemaError(
      'MODEL_IN_USE',
      `Model '${slug}' is the target of relations in: ${users.map((m) => m.slug).join(', ')}. Remove those fields first.`,
      409
    );
  }
  return applyChange(conn, prev, null, opts);
}

export interface ModelChangeRecord {
  id: string;
  model: string;
  statements: string;
  hash: string;
  backup: string | null;
  appliedBy: string | null;
  appliedAt: string;
}

/** The audit trail of generated DDL. Pass a slug to filter. */
export async function listModelChanges(conn: DatabaseConnection, slug?: string): Promise<ModelChangeRecord[]> {
  const sql = await ensureTables(conn);
  const rows = slug
    ? await sql.all('SELECT * FROM mayo_model_changes WHERE model = ? ORDER BY applied_at, id', [slug])
    : await sql.all('SELECT * FROM mayo_model_changes ORDER BY applied_at, id');
  return rows.map((r) => ({
    id: String(r.id),
    model: String(r.model),
    statements: String(r.statements),
    hash: String(r.hash),
    backup: (r.backup as string | null) ?? null,
    appliedBy: (r.applied_by as string | null) ?? null,
    appliedAt: String(r.applied_at),
  }));
}

// ---------------------------------------------------------------------------------------------
// Records

export type ModelRecord = Record<string, unknown> & { id: string; created_at: string; updated_at: string };

const SLUG_VALUE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DECIMAL_RE = /^-?\d{1,18}(?:\.\d{1,12})?$/;
const SEARCHABLE = new Set(['text', 'richtext', 'slug', 'email', 'url', 'select']);
/** Query-string keys of the list endpoint that are not filters. */
export const RESERVED_QUERY = new Set(['page', 'limit', 'search', 'sort', 'include']);

function fieldSchema(f: ModelField): z.ZodType {
  const len = (s: z.ZodString) => {
    let out = s;
    if (f.min !== undefined) out = out.min(f.min);
    if (f.max !== undefined) out = out.max(f.max);
    if (f.pattern !== undefined) out = out.regex(new RegExp(f.pattern), `Must match ${f.pattern}`);
    return out;
  };
  const range = (n: number, ctx: z.RefinementCtx) => {
    if (f.min !== undefined && n < f.min) ctx.addIssue({ code: 'custom', message: `Must be at least ${f.min}.` });
    if (f.max !== undefined && n > f.max) ctx.addIssue({ code: 'custom', message: `Must be at most ${f.max}.` });
  };
  switch (f.type) {
    case 'text':
      return len(z.string().max(f.max ?? 10_000));
    case 'richtext':
      return len(z.string().max(f.max ?? 200_000));
    case 'slug':
      return len(z.string().max(200).regex(SLUG_VALUE_RE, 'Use lowercase letters, numbers and hyphens.'));
    case 'email':
      return len(z.string().max(254)).pipe(z.email());
    case 'url':
      return len(z.string().max(2000)).pipe(z.url({ protocol: /^https?$/ }));
    case 'number':
      return z.number().finite().superRefine(range);
    case 'decimal':
      return z
        .union([z.number().finite(), z.string().regex(DECIMAL_RE, 'Must be a decimal number.')])
        .superRefine((v, ctx) => range(Number(v), ctx))
        .transform((v) => String(v));
    case 'boolean':
      return z.boolean();
    case 'datetime':
      return z
        .string()
        .max(64)
        .refine((v) => !Number.isNaN(Date.parse(v)), 'Must be a date/time.')
        .transform((v) => new Date(v).toISOString());
    case 'select':
      return z.enum(f.options as [string, ...string[]]);
    case 'media':
    case 'belongsTo':
      return z.string().min(1).max(100);
    case 'json':
      return z.json();
    case 'manyToMany':
      return z.array(z.string().min(1).max(100)).max(1000).transform((ids) => [...new Set(ids)]);
  }
}

/** Zod schema for a record body. Empty strings count as "no value". `partial` for updates. */
export function recordSchema(model: ModelDefinition, partial = false) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of model.fields) {
    const base = fieldSchema(f);
    const value = f.required ? base : base.nullable();
    const withEmpty = z.preprocess((v) => (v === '' ? null : v), f.required && !partial ? value : value.optional());
    shape[f.name] = withEmpty;
  }
  return z.object(shape).strict();
}

function toDb(f: ModelField, v: unknown, conn: DatabaseConnection): unknown {
  if (v === null || v === undefined) return null;
  if (f.type === 'boolean') return dialectDdl(conn.dialect).bool(Boolean(v));
  if (f.type === 'json') return JSON.stringify(v);
  if (f.type === 'richtext') return sanitizePluginHtml(String(v));
  return v;
}

function fromDb(f: ModelField, v: unknown, dialect: DatabaseConnection['dialect']): unknown {
  if (v === null || v === undefined) return null;
  switch (f.type) {
    case 'boolean':
      return v === true || v === 1 || v === '1' || v === 't';
    case 'number':
      return Number(v);
    case 'decimal':
      // MySQL pads to the column scale (49.9000000000); drop the padding.
      return dialect === 'mysql' ? String(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : String(v);
    case 'json':
      return typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
    default:
      return v;
  }
}

async function loadRecords(conn: DatabaseConnection, model: ModelDefinition, rows: Row[]): Promise<ModelRecord[]> {
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const records = rows.map((row) => {
    const rec: Row = { id: row.id, created_at: row.created_at, updated_at: row.updated_at };
    for (const f of model.fields) if (f.type !== 'manyToMany') rec[f.name] = fromDb(f, row[f.name], conn.dialect);
    return rec as ModelRecord;
  });
  const ids = records.map((r) => r.id);
  for (const f of model.fields) {
    if (f.type !== 'manyToMany') continue;
    const byId = new Map<string, string[]>(ids.map((id) => [id, []]));
    if (ids.length > 0) {
      const links = await sql.all(
        `SELECT source_id, target_id FROM ${quote(joinTableName(model.slug, f.name))} WHERE source_id IN (${ids.map(() => '?').join(', ')}) ORDER BY target_id`,
        ids
      );
      for (const l of links) byId.get(String(l.source_id))?.push(String(l.target_id));
    }
    for (const r of records) r[f.name] = byId.get(r.id) ?? [];
  }
  return records;
}

export interface ListRecordsQuery {
  page?: number;
  limit?: number;
  search?: string;
  /** `field` or `-field` (descending). Default `-created_at`. */
  sort?: string;
  /** `{ field: value }` (equals) or `{ 'field.op': value }`, op: eq ne gt gte lt lte like. */
  filters?: Record<string, string>;
}

function filterValue(f: ModelField | undefined, raw: string, conn: DatabaseConnection): unknown {
  if (!f) return raw; // id / created_at / updated_at
  if (f.type === 'number' || f.type === 'decimal') {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new SchemaError('VALIDATION_ERROR', `Filter on "${f.name}" needs a number.`, 400);
    return n;
  }
  if (f.type === 'boolean') {
    if (raw !== 'true' && raw !== 'false') throw new SchemaError('VALIDATION_ERROR', `Filter on "${f.name}" needs true or false.`, 400);
    return dialectDdl(conn.dialect).bool(raw === 'true');
  }
  return raw;
}

const OPS: Record<string, string> = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

export async function listRecords(conn: DatabaseConnection, slug: string, q: ListRecordsQuery = {}): Promise<{ items: ModelRecord[]; total: number; page: number; limit: number }> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const fields = new Map(model.fields.map((f) => [f.name, f]));
  const where: string[] = [];
  const params: unknown[] = [];

  for (const [key, raw] of Object.entries(q.filters ?? {})) {
    const [name = '', op = 'eq', ...rest] = key.split('.');
    const f = fields.get(name);
    if (rest.length > 0 || (!f && !['id', 'created_at', 'updated_at'].includes(name)) || (!OPS[op] && op !== 'like')) {
      throw new SchemaError('VALIDATION_ERROR', `Unknown filter "${key}".`, 400);
    }
    if (f?.type === 'manyToMany') {
      if (op !== 'eq') throw new SchemaError('VALIDATION_ERROR', `Relation filter "${key}" supports only equality.`, 400);
      where.push(`${quote('id')} IN (SELECT source_id FROM ${quote(joinTableName(model.slug, f.name))} WHERE target_id = ?)`);
      params.push(raw);
    } else if (f?.type === 'json' || f?.type === 'richtext') {
      throw new SchemaError('VALIDATION_ERROR', `Field "${name}" cannot be filtered.`, 400);
    } else if (op === 'like') {
      where.push(`LOWER(${quote(name)}) LIKE ?`);
      params.push(`%${raw.toLowerCase()}%`);
    } else {
      where.push(`${quote(name)} ${OPS[op]} ?`);
      params.push(filterValue(f, raw, conn));
    }
  }

  const search = q.search?.trim().slice(0, 200);
  const searchable = model.fields.filter((f) => SEARCHABLE.has(f.type));
  if (search && searchable.length > 0) {
    where.push(`(${searchable.map((f) => `LOWER(${quote(f.name)}) LIKE ?`).join(' OR ')})`);
    for (let i = 0; i < searchable.length; i++) params.push(`%${search.toLowerCase()}%`);
  }

  let order = `${quote('created_at')} DESC`;
  if (q.sort) {
    const desc = q.sort.startsWith('-');
    const name = desc ? q.sort.slice(1) : q.sort;
    const f = fields.get(name);
    const sortable = f ? !['manyToMany', 'json', 'richtext'].includes(f.type) : ['id', 'created_at', 'updated_at'].includes(name);
    if (!sortable) throw new SchemaError('VALIDATION_ERROR', `Cannot sort by "${name}".`, 400);
    order = `${quote(name)} ${desc ? 'DESC' : 'ASC'}`;
  }

  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 20) || 20));
  const table = quote(tableName(model.slug));
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const sql = sqlFor(conn);
  const [countRow] = await sql.all(`SELECT COUNT(*) AS n FROM ${table}${whereSql}`, params);
  const rows = await sql.all(`SELECT * FROM ${table}${whereSql} ORDER BY ${order}, ${quote('id')} ASC LIMIT ? OFFSET ?`, [
    ...params,
    limit,
    (page - 1) * limit,
  ]);
  return { items: await loadRecords(conn, model, rows), total: Number(countRow?.n ?? 0), page, limit };
}

/** Finds a record by id, or by the model's first slug field. */
export async function getRecord(
  conn: DatabaseConnection,
  slug: string,
  idOrSlug: string,
  opts: { withRelated?: boolean } = {}
): Promise<ModelRecord | null> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const table = quote(tableName(model.slug));
  let rows = await sql.all(`SELECT * FROM ${table} WHERE ${quote('id')} = ?`, [idOrSlug]);
  const slugField = model.fields.find((f) => f.type === 'slug');
  if (rows.length === 0 && slugField) rows = await sql.all(`SELECT * FROM ${table} WHERE ${quote(slugField.name)} = ? LIMIT 1`, [idOrSlug]);
  if (rows.length === 0) return null;
  const [record] = await loadRecords(conn, model, rows);
  if (opts.withRelated) record!._related = await hasMany(conn, model.slug, record!.id);
  return record!;
}

/** hasMany: ids of records in other models whose belongsTo field points at this record. */
async function hasMany(conn: DatabaseConnection, slug: string, id: string): Promise<Record<string, Record<string, string[]>>> {
  const { quote } = dialectDdl(conn.dialect);
  const out: Record<string, Record<string, string[]>> = {};
  for (const m of await listModels(conn)) {
    for (const f of m.fields) {
      if (f.type !== 'belongsTo' || f.target !== slug) continue;
      const rows = await sqlFor(conn).all(`SELECT id FROM ${quote(tableName(m.slug))} WHERE ${quote(f.name)} = ? ORDER BY id`, [id]);
      (out[m.slug] ??= {})[f.name] = rows.map((r) => String(r.id));
    }
  }
  return out;
}

async function validateRecord(conn: DatabaseConnection, model: ModelDefinition, input: unknown, partial: boolean, selfId?: string): Promise<Row> {
  const parsed = recordSchema(model, partial).safeParse(input ?? {});
  if (!parsed.success) {
    throw new SchemaError(
      'VALIDATION_ERROR',
      'Some fields are invalid.',
      400,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  const data = parsed.data as Row;
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const issues: Array<{ path: string; message: string }> = [];
  for (const f of model.fields) {
    const v = data[f.name];
    if (v === undefined || v === null) continue;
    if (f.type === 'belongsTo' || f.type === 'manyToMany') {
      const ids = f.type === 'belongsTo' ? [v as string] : (v as string[]);
      if (ids.length === 0) continue;
      const found = await sql.all(`SELECT id FROM ${quote(tableName(f.target!))} WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
      if (found.length !== ids.length) issues.push({ path: f.name, message: `Unknown ${f.target} record.` });
    }
    if (f.unique) {
      const dup = await sql.all(`SELECT id FROM ${quote(tableName(model.slug))} WHERE ${quote(f.name)} = ? AND id <> ? LIMIT 1`, [toDb(f, v, conn), selfId ?? '']);
      if (dup.length > 0) issues.push({ path: f.name, message: 'This value is already used.' });
    }
  }
  if (issues.length > 0) {
    const unique = issues.every((i) => i.message === 'This value is already used.');
    throw new SchemaError(unique ? 'UNIQUE_VIOLATION' : 'VALIDATION_ERROR', 'Some fields are invalid.', unique ? 409 : 400, issues);
  }
  return data;
}

async function writeLinks(sql: Sql, conn: DatabaseConnection, model: ModelDefinition, id: string, data: Row): Promise<void> {
  const { quote } = dialectDdl(conn.dialect);
  for (const f of model.fields) {
    if (f.type !== 'manyToMany' || data[f.name] === undefined) continue;
    const join = quote(joinTableName(model.slug, f.name));
    await sql.run(`DELETE FROM ${join} WHERE source_id = ?`, [id]);
    for (const target of (data[f.name] as string[] | null) ?? []) {
      await sql.run(`INSERT INTO ${join} (source_id, target_id) VALUES (?, ?)`, [id, target]);
    }
  }
}

function uniqueConflict(err: unknown): never {
  const e = err as { code?: string; message?: string };
  if (e.code === '23505' || e.code === 'ER_DUP_ENTRY' || e.code === 'SQLITE_CONSTRAINT_UNIQUE' || e.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
    throw new SchemaError('UNIQUE_VIOLATION', 'A unique value is already used.', 409);
  }
  throw err;
}

export async function createRecord(conn: DatabaseConnection, slug: string, input: unknown): Promise<ModelRecord> {
  const model = await requireModel(conn, slug);
  const data = await validateRecord(conn, model, input, false);
  const { quote } = dialectDdl(conn.dialect);
  const id = randomUUID();
  const now = new Date().toISOString();
  const scalar = model.fields.filter((f) => f.type !== 'manyToMany' && data[f.name] !== undefined);
  const cols = ['id', 'created_at', 'updated_at', ...scalar.map((f) => f.name)];
  await inTransaction(conn, async (sql) => {
    await sql
      .run(`INSERT INTO ${quote(tableName(model.slug))} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, [
        id,
        now,
        now,
        ...scalar.map((f) => toDb(f, data[f.name], conn)),
      ])
      .catch(uniqueConflict);
    await writeLinks(sql, conn, model, id, data);
  });
  return (await getRecord(conn, model.slug, id))!;
}

export async function updateRecord(conn: DatabaseConnection, slug: string, id: string, input: unknown): Promise<ModelRecord | null> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const [exists] = await sqlFor(conn).all(`SELECT id FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  if (!exists) return null;
  const data = await validateRecord(conn, model, input, true, id);
  const scalar = model.fields.filter((f) => f.type !== 'manyToMany' && data[f.name] !== undefined);
  await inTransaction(conn, async (sql) => {
    await sql
      .run(
        `UPDATE ${quote(tableName(model.slug))} SET ${['updated_at', ...scalar.map((f) => f.name)].map((c) => `${quote(c)} = ?`).join(', ')} WHERE id = ?`,
        [new Date().toISOString(), ...scalar.map((f) => toDb(f, data[f.name], conn)), id]
      )
      .catch(uniqueConflict);
    await writeLinks(sql, conn, model, id, data);
  });
  return getRecord(conn, model.slug, id);
}

export async function deleteRecord(conn: DatabaseConnection, slug: string, id: string): Promise<boolean> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const [exists] = await sql.all(`SELECT id FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  if (!exists) return false;
  await sql.run(`DELETE FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  return true;
}

/** `.d.ts` source for all models (`mayo generate:types`). */
export function modelTypesSource(models: ModelDefinition[]): string {
  const tsType = (f: ModelField): string => {
    switch (f.type) {
      case 'number':
        return 'number';
      case 'boolean':
        return 'boolean';
      case 'json':
        return 'unknown';
      case 'select':
        return f.options!.map((o) => JSON.stringify(o)).join(' | ');
      case 'manyToMany':
        return 'string[]';
      default:
        return 'string';
    }
  };
  const pascal = (slug: string) => slug.split('_').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
  const lines = ['/* Generated by `mayo generate:types` from the Model Builder. Do not edit. */', ''];
  for (const m of models) {
    lines.push(`/** ${m.label.replace(/\*\//g, '* /')} (REST: /api/v1/models/${m.slug}) */`, `export interface ${pascal(m.slug)} {`);
    lines.push('  id: string;', '  created_at: string;', '  updated_at: string;');
    for (const f of m.fields) {
      lines.push(`  ${f.name}: ${tsType(f)}${f.required || f.type === 'manyToMany' ? '' : ' | null'};`);
    }
    lines.push('}', '');
  }
  lines.push('export interface MayoModels {');
  for (const m of models) lines.push(`  ${m.slug}: ${pascal(m.slug)};`);
  lines.push('}', '');
  return lines.join('\n');
}
