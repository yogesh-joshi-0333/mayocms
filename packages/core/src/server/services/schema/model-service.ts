/**
 * @module services/schema/model-service.ts
 * @description Model Builder: model definitions (stored in `mayo_models`), real per-model tables
 * changed through generated DDL (each change recorded with its SHA-256 in `mayo_model_changes`),
 * per-model RBAC permissions, and record CRUD with server-side validation.
 *
 * Both bookkeeping tables are created at runtime (like `mayo_site_migrations`), so no core
 * migration is needed. All raw SQL takes identifiers from validated names only and values as parameters.
 */

import { MAX_PATTERN_INPUT } from './safe-pattern.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool as MysqlPool, PoolConnection as MysqlConnection } from 'mysql2/promise';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { DatabaseConnection } from '../../db/client.js';
import { execTransaction, waitForForeignSqliteTx } from '../../db/async-adapter.js';
import { sanitizePluginHtml } from '../content/html-sanitizer.js';
import { SchemaError } from './schema-service.js';
import { compileComputedFields, evaluateExpression, expressionRefs, parseExpression, type ExprType } from './model-expression.js';
import {
  builtinExprTypes,
  dialectDdl,
  hasColumn,
  isValidDateOnly,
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

/** `all` exists only for owner-only models: access to every record, not just one's own. */
export type ModelAction = 'read' | 'create' | 'update' | 'delete' | 'publish' | 'all';
export const MODEL_ACTIONS: ModelAction[] = ['read', 'create', 'update', 'delete', 'publish'];
export const modelPermission = (slug: string, action: ModelAction) => `model:${slug}:${action}`;
/** Roles that get a new model's permission by default. */
const DEFAULT_ROLES: Record<ModelAction, string[]> = {
  read: ['super-admin', 'admin'],
  create: ['super-admin', 'admin'],
  update: ['super-admin', 'admin'],
  delete: ['super-admin', 'admin'],
  publish: ['super-admin', 'admin', 'editor'],
  all: ['super-admin', 'admin'],
};

export interface ModelActor {
  id?: string;
  roleId: string;
  permissions: string[];
}

export function canAccessModel(model: ModelDefinition, actor: ModelActor | null | undefined, action: ModelAction): boolean {
  if (action === 'read' && model.publicRead) return true;
  if (!actor) return false;
  return actor.roleId === 'super-admin' || actor.permissions.includes(modelPermission(model.slug, action));
}

/** Readers without update permission see only published records of a publishable model. */
export function publishedOnlyFor(model: ModelDefinition, actor: ModelActor | null | undefined): boolean {
  return Boolean(model.publishable) && !canAccessModel(model, actor, 'update');
}

/**
 * Whose records `actor` is limited to: undefined = no limit, '' = nobody's. Callers acting for a person
 * pass `actor` (null when signed out); code acting for the site itself leaves it out.
 */
export function ownerScope(model: ModelDefinition, opts: { actor?: ModelActor | null }): string | undefined {
  if (!model.ownerOnly || !('actor' in opts)) return undefined;
  const actor = opts.actor;
  if (actor && (actor.roleId === 'super-admin' || actor.permissions.includes(modelPermission(model.slug, 'all')))) return undefined;
  return actor?.id ?? '';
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

export async function inTransaction<T>(conn: DatabaseConnection, fn: (sql: Sql) => Promise<T>): Promise<T> {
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
    // Models made before an action existed (e.g. publish) get its permission now.
    for (const row of await sql.all('SELECT slug FROM mayo_models')) {
      for (const action of MODEL_ACTIONS) await addPermission(sql, String(row.slug), action, DEFAULT_ROLES[action]);
    }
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
    ...(m.publishable ? { publishable: true } : {}),
    ...(m.ownerOnly ? { ownerOnly: true } : {}),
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

/** Full database backup before a destructive change (SQLite file copy, or a logical .json.gz on PostgreSQL/MySQL). */
async function backupBefore(conn: DatabaseConnection, model: ModelDefinition): Promise<string> {
  // Loaded lazily: the backup module imports this one.
  const { createSiteBackup } = await import('../db/logical-backup.js');
  return (await createSiteBackup(conn, { prefix: `mayo-before-model-${model.slug.replace(/_/g, '-')}` })).fileName;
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
  await refuseTooLongForKey(conn, prev, next);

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
    if (next?.ownerOnly) await addPermission(sql, next.slug, 'all', DEFAULT_ROLES.all);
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

/**
 * On MySQL a text column that becomes unique or indexed is first turned into VARCHAR(255);
 * a longer existing value would fail (or be truncated) part-way through, and MySQL DDL is
 * not transactional, so refuse before any statement runs.
 */
async function refuseTooLongForKey(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<void> {
  if (!prev || !next || conn.dialect !== 'mysql') return;
  const { quote } = dialectDdl(conn.dialect);
  const textLike = new Set(['text', 'slug', 'email', 'url']);
  const before = new Map(prev.fields.map((f) => [f.id, f]));
  for (const n of next.fields) {
    const f = before.get(n.id);
    if (!f || !(n.unique || n.index) || f.unique || f.index || !textLike.has(f.type) || !textLike.has(n.type)) continue;
    const col = quote(f.name);
    const [long] = await sqlFor(conn).all(
      `SELECT 1 AS x FROM ${quote(tableName(prev.slug))} WHERE ${col} IS NOT NULL AND CHAR_LENGTH(${col}) > ${MYSQL_KEY_LENGTH} LIMIT 1`
    );
    if (long) {
      throw new SchemaError(
        'SCHEMA_CHANGE_FAILED',
        `The database refused the change: field "${n.name}" has values longer than ${MYSQL_KEY_LENGTH} characters, so it cannot be ${n.unique ? 'unique' : 'indexed'} on MySQL, and nothing was changed. Shorten those values first.`,
        409
      );
    }
  }
}

// Plain SELECT-then-INSERT (no ON CONFLICT / INSERT IGNORE) so the same SQL runs on every engine.
async function grant(sql: Sql, roleId: string, permissionId: string): Promise<void> {
  const [has] = await sql.all('SELECT 1 AS x FROM role_permissions WHERE role_id = ? AND permission_id = ?', [roleId, permissionId]);
  if (!has) await sql.run('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [roleId, permissionId]);
}

/** Creates a model permission if it is missing and grants it to `roles` (existing roles only); false if it existed. */
async function addPermission(sql: Sql, slug: string, action: ModelAction, roles: string[]): Promise<boolean> {
  const id = modelPermission(slug, action);
  if ((await sql.all('SELECT 1 AS x FROM permissions WHERE id = ?', [id])).length > 0) return false;
  await sql.run('INSERT INTO permissions (id, description) VALUES (?, ?)', [id, `${action[0]!.toUpperCase()}${action.slice(1)} records of the "${slug}" model`]);
  const existing = roles.length ? await sql.all(`SELECT id FROM roles WHERE id IN (${roles.map(() => '?').join(', ')})`, roles) : [];
  for (const role of existing) await grant(sql, String(role.id), id);
  return true;
}

/** Adds, renames or removes the model's permissions (inside the model change's transaction); new ones go to DEFAULT_ROLES. */
async function syncPermissions(sql: Sql, prevSlug: string | null, nextSlug: string | null): Promise<void> {
  if (prevSlug === nextSlug) return;
  // "all" is only there for owner-only models (added after this, see applyChange); a rename carries it over.
  const owned = prevSlug ? (await sql.all('SELECT 1 AS x FROM permissions WHERE id = ?', [modelPermission(prevSlug, 'all')])).length > 0 : false;
  for (const action of owned ? [...MODEL_ACTIONS, 'all' as const] : MODEL_ACTIONS) {
    if (nextSlug) {
      if (prevSlug) {
        await addPermission(sql, nextSlug, action, []);
        const roles = await sql.all('SELECT role_id AS id FROM role_permissions WHERE permission_id = ?', [modelPermission(prevSlug, action)]);
        for (const role of roles) await grant(sql, String(role.id), modelPermission(nextSlug, action));
      } else {
        await addPermission(sql, nextSlug, action, DEFAULT_ROLES[action]);
      }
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
    const owner = prev.file.startsWith('plugin:') ? `the plugin "${prev.file.slice(7)}". Update the plugin instead` : `${prev.file}. Edit that file instead`;
    throw new SchemaError('CODE_OWNED', `Model '${prev.slug}' is defined in ${owner}.`, 409);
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

export async function countModelChanges(conn: DatabaseConnection, slug?: string): Promise<number> {
  const sql = await ensureTables(conn);
  const [row] = slug
    ? await sql.all('SELECT COUNT(*) AS n FROM mayo_model_changes WHERE model = ?', [slug])
    : await sql.all('SELECT COUNT(*) AS n FROM mayo_model_changes');
  return Number(row?.n ?? 0);
}

/**
 * The audit trail of generated DDL. Pass a slug to filter. Without options it
 * returns every change (internal callers); the route pages it.
 */
export async function listModelChanges(
  conn: DatabaseConnection,
  slug?: string,
  options: { limit?: number; offset?: number } = {}
): Promise<ModelChangeRecord[]> {
  const sql = await ensureTables(conn);
  const limit = options.limit ?? 100000;
  const offset = options.offset ?? 0;
  const rows = slug
    ? await sql.all('SELECT * FROM mayo_model_changes WHERE model = ? ORDER BY applied_at, id LIMIT ? OFFSET ?', [slug, limit, offset])
    : await sql.all('SELECT * FROM mayo_model_changes ORDER BY applied_at, id LIMIT ? OFFSET ?', [limit, offset]);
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
export const RESERVED_QUERY = new Set(['page', 'limit', 'search', 'sort', 'include', 'fields']);

/** Unique or indexed text columns are VARCHAR(255) on MySQL (it cannot index TEXT): see `dialectDdl`. */
const MYSQL_KEY_LENGTH = 255;

function fieldSchema(f: ModelField, dialect?: DatabaseConnection['dialect']): z.ZodType {
  const len = (s: z.ZodString) => {
    // A longer value would be a database error (or silent truncation) on MySQL; make it a field error instead.
    let out = (f.unique || f.index) && dialect === 'mysql' ? s.max(MYSQL_KEY_LENGTH) : s;
    if (f.min !== undefined) out = out.min(f.min);
    if (f.max !== undefined) out = out.max(f.max);
    if (f.pattern !== undefined) {
      // One check, so an over-long value is refused before the expression ever runs on it.
      const re = new RegExp(f.pattern);
      out = out.refine((v) => v.length <= MAX_PATTERN_INPUT && re.test(v), `Must match ${f.pattern}`);
    }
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
    case 'date':
      return z.string().refine(isValidDateOnly, 'Must be a date as YYYY-MM-DD.');
    case 'select':
      return z.enum(f.options as [string, ...string[]]);
    case 'multiselect': {
      const arr = z.array(z.enum(f.options as [string, ...string[]])).max(50).transform((v) => [...new Set(v)]);
      return f.required ? arr.refine((v) => v.length > 0, 'Pick at least one.') : arr;
    }
    case 'media':
    case 'belongsTo':
      return z.string().min(1).max(100);
    case 'json':
      return z.json();
    case 'manyToMany':
      return z.array(z.string().min(1).max(100)).max(1000).transform((ids) => [...new Set(ids)]);
    case 'computed':
      return z.never();
  }
}

export const STATUSES = ['draft', 'published'] as const;

/** Zod schema for a record body. Empty strings count as "no value". `partial` for updates; `dialect` adds engine limits. */
export function recordSchema(model: ModelDefinition, partial = false, dialect?: DatabaseConnection['dialect']) {
  const shape: Record<string, z.ZodType> = {};
  if (model.publishable) shape.status = z.enum(STATUSES).optional();
  for (const f of model.fields) {
    if (f.type === 'computed') continue;
    const base = fieldSchema(f, dialect);
    const value = f.required ? base : base.nullable();
    const mustGive = f.required && !partial && f.default === undefined;
    const withEmpty = z.preprocess((v) => (v === '' ? null : v), mustGive ? value : value.optional());
    shape[f.name] = withEmpty;
  }
  return z.object(shape).strict();
}

function toDb(f: ModelField, v: unknown, conn: DatabaseConnection): unknown {
  if (v === null || v === undefined) return null;
  if (f.type === 'boolean') return dialectDdl(conn.dialect).bool(Boolean(v));
  if (f.type === 'json' || f.type === 'multiselect') return JSON.stringify(v);
  if (f.type === 'richtext') return sanitizePluginHtml(String(v));
  return v;
}

function fromDb(f: ModelField, v: unknown, dialect: DatabaseConnection['dialect']): unknown {
  if (v === null || v === undefined) return f.type === 'multiselect' ? [] : null;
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
    case 'multiselect': {
      if (Array.isArray(v)) return v;
      try { const parsed = JSON.parse(String(v)) as unknown; return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    default:
      return v;
  }
}

async function loadRecords(conn: DatabaseConnection, model: ModelDefinition, rows: Row[]): Promise<ModelRecord[]> {
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const records = rows.map((row) => {
    const rec: Row = { id: row.id, created_at: row.created_at, updated_at: row.updated_at };
    if (model.publishable) rec.status = row.status;
    if (model.ownerOnly) rec.owner_id = row.owner_id ?? null;
    for (const f of model.fields) if (hasColumn(f)) rec[f.name] = fromDb(f, row[f.name], conn.dialect);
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
  addComputed(model, records);
  return records;
}

/** Computed fields are evaluated on read, in dependency order, and never stored. */
function addComputed(model: ModelDefinition, records: ModelRecord[]): void {
  if (!model.fields.some((f) => f.type === 'computed')) return;
  const compiled = compileComputedFields(model.fields, builtinExprTypes(model));
  const decimals = new Set(model.fields.filter((f) => f.type === 'decimal').map((f) => f.name));
  for (const rec of records) {
    const get = (name: string) => {
      const v = Object.hasOwn(rec, name) ? rec[name] : null;
      if (v === null || v === undefined) return null;
      if (decimals.has(name)) return Number(v);
      return typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? v : null;
    };
    for (const c of compiled) rec[c.name] = evaluateExpression(c.node, get);
  }
}

/** `names` plus every computed field that reads one of them (directly or through another computed field). */
export function withDependentComputed(model: ModelDefinition, names: Set<string>): Set<string> {
  const out = new Set(names);
  const computed = model.fields.filter((f) => f.type === 'computed').map((f) => ({ name: f.name, refs: expressionRefs(parseExpression(f.expression ?? '')) }));
  for (let changed = out.size > 0; changed; ) {
    changed = false;
    for (const c of computed) {
      if (!out.has(c.name) && [...c.refs].some((r) => out.has(r))) {
        out.add(c.name);
        changed = true;
      }
    }
  }
  return out;
}

/** Result type of each computed field (for generate:types). */
export function computedTypes(model: ModelDefinition): Map<string, ExprType> {
  return new Map(compileComputedFields(model.fields, builtinExprTypes(model)).map((c) => [c.name, c.type]));
}

export interface ListRecordsQuery {
  page?: number;
  limit?: number;
  search?: string;
  /** `field` or `-field` (descending). Default `-created_at`. */
  sort?: string;
  /** `{ field: value }` (equals) or `{ 'field.op': value }`, op: eq ne gt gte lt lte like contains in nin null between. At most 10. */
  filters?: Record<string, string>;
  /** Sparse fieldset: only `id` plus these fields come back. Unknown names are refused. */
  fields?: string[];
  /** Who is asking, for owner-only models (see ownerScope). */
  actor?: ModelActor | null;
  /** Only `status = 'published'` records (publishable models; see publishedOnlyFor). */
  publishedOnly?: boolean;
}

const builtinColumns = (model: ModelDefinition) => ['id', 'created_at', 'updated_at', ...(model.publishable ? ['status'] : []), ...(model.ownerOnly ? ['owner_id'] : [])];

function filterValue(f: ModelField | undefined, raw: string, conn: DatabaseConnection): unknown {
  if (!f) return raw; // id / created_at / updated_at
  if (f.type === 'date' && !isValidDateOnly(raw)) {
    throw new SchemaError('VALIDATION_ERROR', `Filter on "${f.name}" needs a date as YYYY-MM-DD.`, 400);
  }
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
const FILTER_OPS = new Set([...Object.keys(OPS), 'like', 'contains', 'in', 'nin', 'null', 'between']);
export const MAX_MODEL_FILTERS = 10;
const MAX_FILTER_LIST = 100;

/** LIKE pattern where the caller's %, _ and ! are literal (`ESCAPE '!'` works on SQLite, PostgreSQL and MySQL). */
const likePattern = (raw: string) => `%${raw.toLowerCase().replace(/[!%_]/g, (c) => `!${c}`)}%`;

/** Keeps only `id` plus the asked-for fields; an unknown name is a 400, never silently dropped. */
export function projectFields(model: ModelDefinition, record: ModelRecord, wanted?: string[]): ModelRecord {
  if (!wanted || wanted.length === 0) return record;
  const known = new Set([...builtinColumns(model), ...model.fields.map((f) => f.name)]);
  for (const name of wanted) {
    if (!known.has(name)) throw new SchemaError('VALIDATION_ERROR', `Unknown field "${name}".`, 400);
  }
  const out: Row = { id: record.id };
  for (const name of wanted) if (name !== 'id' && name in record) out[name] = record[name];
  return out as ModelRecord;
}

export async function listRecords(conn: DatabaseConnection, slug: string, q: ListRecordsQuery = {}): Promise<{ items: ModelRecord[]; total: number; page: number; limit: number }> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const fields = new Map(model.fields.map((f) => [f.name, f]));
  const where: string[] = [];
  const params: unknown[] = [];

  const filterEntries = Object.entries(q.filters ?? {});
  if (filterEntries.length > MAX_MODEL_FILTERS) {
    throw new SchemaError('VALIDATION_ERROR', `At most ${MAX_MODEL_FILTERS} filters at once.`, 400);
  }
  for (const [key, raw] of filterEntries) {
    const [name = '', op = 'eq', ...rest] = key.split('.');
    const f = fields.get(name);
    if (rest.length > 0 || (!f && !builtinColumns(model).includes(name)) || !FILTER_OPS.has(op)) {
      throw new SchemaError('VALIDATION_ERROR', `Unknown filter "${key}".`, 400);
    }
    if (f?.type === 'computed') {
      // shortcut: computed values exist only after loading; filtering them would need SQL translation or a full scan.
      throw new SchemaError('VALIDATION_ERROR', `Field "${name}" is computed and cannot be filtered.`, 400);
    }
    const list = (): string[] => {
      const items = raw.split(',').map((v) => v.trim());
      if (items.length === 0 || items.length > MAX_FILTER_LIST || items.some((v) => v === '')) {
        throw new SchemaError('VALIDATION_ERROR', `Filter "${key}" needs 1 to ${MAX_FILTER_LIST} comma-separated values.`, 400);
      }
      return items;
    };
    if (f?.type === 'manyToMany') {
      const join = quote(joinTableName(model.slug, f.name));
      if (op === 'null') {
        if (raw !== 'true' && raw !== 'false') throw new SchemaError('VALIDATION_ERROR', `Filter "${key}" needs true or false.`, 400);
        where.push(`${raw === 'true' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM ${join} WHERE source_id = ${quote(tableName(model.slug))}.${quote('id')})`);
      } else if (op === 'eq' || op === 'in' || op === 'nin') {
        const ids = op === 'eq' ? [raw] : list();
        const marks = ids.map(() => '?').join(', ');
        where.push(`${quote('id')} ${op === 'nin' ? 'NOT ' : ''}IN (SELECT source_id FROM ${join} WHERE target_id IN (${marks}))`);
        params.push(...ids);
      } else {
        throw new SchemaError('VALIDATION_ERROR', `Relation filter "${key}" supports eq, in, nin and null.`, 400);
      }
    } else if (f?.type === 'json' || f?.type === 'richtext' || f?.type === 'multiselect') {
      throw new SchemaError('VALIDATION_ERROR', `Field "${name}" cannot be filtered.`, 400);
    } else if (op === 'null') {
      if (raw !== 'true' && raw !== 'false') throw new SchemaError('VALIDATION_ERROR', `Filter "${key}" needs true or false.`, 400);
      where.push(`${quote(name)} IS ${raw === 'true' ? '' : 'NOT '}NULL`);
    } else if (op === 'like' || op === 'contains') {
      where.push(`LOWER(${quote(name)}) LIKE ? ESCAPE '!'`);
      params.push(likePattern(raw));
    } else if (op === 'in' || op === 'nin') {
      const values = list().map((v) => filterValue(f, v, conn));
      where.push(`${quote(name)} ${op === 'nin' ? 'NOT ' : ''}IN (${values.map(() => '?').join(', ')})`);
      params.push(...values);
    } else if (op === 'between') {
      const parts = raw.split(',').map((v) => v.trim());
      if (parts.length !== 2 || parts.some((v) => v === '')) {
        throw new SchemaError('VALIDATION_ERROR', `Filter "${key}" needs two comma-separated values, low first.`, 400);
      }
      const [lo, hi] = parts.map((v) => filterValue(f, v, conn));
      if ((typeof lo === 'number' && typeof hi === 'number' && lo > hi) || (typeof lo === 'string' && typeof hi === 'string' && lo > hi)) {
        throw new SchemaError('VALIDATION_ERROR', `Filter "${key}": the low value is above the high value.`, 400);
      }
      where.push(`${quote(name)} BETWEEN ? AND ?`);
      params.push(lo, hi);
    } else {
      where.push(`${quote(name)} ${OPS[op]} ?`);
      params.push(filterValue(f, raw, conn));
    }
  }

  const scope = ownerScope(model, q);
  if (scope !== undefined) {
    where.push(`${quote('owner_id')} = ?`);
    params.push(scope);
  }

  if (q.publishedOnly && model.publishable) {
    where.push(`${quote('status')} = ?`);
    params.push('published');
  }

  const search = q.search?.trim().slice(0, 200);
  const searchable = model.fields.filter((f) => SEARCHABLE.has(f.type));
  if (search && searchable.length > 0) {
    where.push(`(${searchable.map((f) => `LOWER(${quote(f.name)}) LIKE ? ESCAPE '!'`).join(' OR ')})`);
    for (let i = 0; i < searchable.length; i++) params.push(likePattern(search));
  }

  let order = `${quote('created_at')} DESC`;
  if (q.sort) {
    const desc = q.sort.startsWith('-');
    const name = desc ? q.sort.slice(1) : q.sort;
    const f = fields.get(name);
    if (f?.type === 'computed') throw new SchemaError('VALIDATION_ERROR', `Cannot sort by "${name}": it is a computed field.`, 400);
    const sortable = f ? !['manyToMany', 'json', 'richtext', 'multiselect'].includes(f.type) : builtinColumns(model).includes(name);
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
  const items = (await loadRecords(conn, model, rows)).map((r) => projectFields(model, r, q.fields));
  return { items, total: Number(countRow?.n ?? 0), page, limit };
}

/** Finds a record by id, or by the model's first slug field. */
export async function getRecord(
  conn: DatabaseConnection,
  slug: string,
  idOrSlug: string,
  opts: { withRelated?: boolean; publishedOnly?: boolean; actor?: ModelActor | null; fields?: string[] } = {}
): Promise<ModelRecord | null> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const table = quote(tableName(model.slug));
  let rows = await sql.all(`SELECT * FROM ${table} WHERE ${quote('id')} = ?`, [idOrSlug]);
  const slugField = model.fields.find((f) => f.type === 'slug');
  if (rows.length === 0 && slugField) rows = await sql.all(`SELECT * FROM ${table} WHERE ${quote(slugField.name)} = ? LIMIT 1`, [idOrSlug]);
  if (rows.length === 0 || (opts.publishedOnly && model.publishable && rows[0]!.status !== 'published')) return null;
  const scope = ownerScope(model, opts);
  if (scope !== undefined && rows[0]!.owner_id !== scope) return null;
  const [record] = await loadRecords(conn, model, rows);
  if (opts.withRelated) record!._related = await hasMany(conn, model.slug, record!.id, opts);
  return projectFields(model, record!, opts.fields);
}

/** hasMany: ids of records in other models whose belongsTo field points at this record. */
async function hasMany(conn: DatabaseConnection, slug: string, id: string, opts: { actor?: ModelActor | null }): Promise<Record<string, Record<string, string[]>>> {
  const { quote } = dialectDdl(conn.dialect);
  const out: Record<string, Record<string, string[]>> = {};
  for (const m of await listModels(conn)) {
    for (const f of m.fields) {
      if (f.type !== 'belongsTo' || f.target !== slug) continue;
      const scope = ownerScope(m, opts);
      const rows = await sqlFor(conn).all(
        `SELECT id FROM ${quote(tableName(m.slug))} WHERE ${quote(f.name)} = ?${scope === undefined ? '' : ` AND ${quote('owner_id')} = ?`} ORDER BY id`,
        scope === undefined ? [id] : [id, scope]
      );
      (out[m.slug] ??= {})[f.name] = rows.map((r) => String(r.id));
    }
  }
  return out;
}

async function validateRecord(conn: DatabaseConnection, model: ModelDefinition, input: unknown, partial: boolean, who: { actor?: ModelActor | null }, selfId?: string): Promise<Row> {
  const computed = model.fields.filter((f) => f.type === 'computed' && input && typeof input === 'object' && Object.hasOwn(input, f.name));
  if (computed.length > 0) {
    throw new SchemaError(
      'VALIDATION_ERROR',
      'Some fields are invalid.',
      400,
      computed.map((f) => ({ path: f.name, message: `"${f.name}" is a computed field and cannot be set.` }))
    );
  }
  let body = input ?? {};
  if (!partial && body && typeof body === 'object' && !Array.isArray(body)) {
    body = { ...(body as Row) };
    for (const f of model.fields) {
      if (f.default !== undefined && ((body as Row)[f.name] === undefined || (body as Row)[f.name] === null || (body as Row)[f.name] === '')) {
        (body as Row)[f.name] = Array.isArray(f.default) ? [...f.default] : f.default;
      }
    }
  }
  const parsed = recordSchema(model, partial, conn.dialect).safeParse(body);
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
      // Someone limited to their own records cannot point at another person's.
      const target = await getModel(conn, f.target!);
      const scope = target ? ownerScope(target, who) : undefined;
      const found = await sql.all(
        `SELECT id FROM ${quote(tableName(f.target!))} WHERE id IN (${ids.map(() => '?').join(', ')})${scope === undefined ? '' : ` AND ${quote('owner_id')} = ?`}`,
        scope === undefined ? ids : [...ids, scope]
      );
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

export interface RecordWriteOptions {
  /** Who is writing, for owner-only models (see ownerScope). */
  actor?: ModelActor | null;
  /** The owner of a new owner-only record, when it is not the actor. */
  owner?: string | null;
  /** No `record_*` event: the write comes from inside a handler of one, which must not set itself off. */
  silent?: boolean;
  /** The caller has `model:<slug>:publish`: may set a publishable record's status to or from published. */
  canPublish?: boolean;
}

function refuseUnpublishable(model: ModelDefinition, from: unknown, to: unknown, opts: RecordWriteOptions): void {
  if (to === undefined || to === from || (from !== 'published' && to !== 'published') || opts.canPublish) return;
  throw new SchemaError('AUTH_FORBIDDEN', `Publishing or unpublishing needs the ${modelPermission(model.slug, 'publish')} permission.`, 403);
}

/** Tells plugins and webhooks a record changed: ids only, never its contents. */
function announce(action: 'record_created' | 'record_updated' | 'record_deleted', model: string, id: string, ownerId: unknown, silent?: boolean): void {
  if (!silent) void pluginEngine.hooks.emit(action, { model, id, ownerId: ownerId ? String(ownerId) : null });
}

export async function createRecord(conn: DatabaseConnection, slug: string, input: unknown, opts: RecordWriteOptions = {}): Promise<ModelRecord> {
  const model = await requireModel(conn, slug);
  const data = await validateRecord(conn, model, input, false, opts);
  if (model.publishable) refuseUnpublishable(model, 'draft', data.status, opts);
  const { quote } = dialectDdl(conn.dialect);
  const id = randomUUID();
  const now = new Date().toISOString();
  const scalar = model.fields.filter((f) => hasColumn(f) && data[f.name] !== undefined);
  const status = model.publishable && data.status !== undefined ? ['status'] : [];
  const owner = model.ownerOnly ? ['owner_id'] : [];
  const cols = ['id', 'created_at', 'updated_at', ...status, ...owner, ...scalar.map((f) => f.name)];
  await inTransaction(conn, async (sql) => {
    await sql
      .run(`INSERT INTO ${quote(tableName(model.slug))} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, [
        id,
        now,
        now,
        ...status.map(() => data.status),
        ...owner.map(() => opts.owner ?? opts.actor?.id ?? null),
        ...scalar.map((f) => toDb(f, data[f.name], conn)),
      ])
      .catch(uniqueConflict);
    await writeLinks(sql, conn, model, id, data);
  });
  const created = (await getRecord(conn, model.slug, id))!;
  announce('record_created', model.slug, id, created.owner_id, opts.silent);
  return created;
}

/** Re-reads the record under the row lock: it must still exist, belong to the same owner and (for someone who may not publish) have the same status. */
async function stillChecked(sql: Sql, conn: DatabaseConnection, model: ModelDefinition, id: string, seen: Row, scope: string | undefined, opts: { canPublish?: boolean }): Promise<boolean> {
  const { quote } = dialectDdl(conn.dialect);
  const [now] = await sql.all(`SELECT * FROM ${quote(tableName(model.slug))} WHERE id = ?${conn.sqlite ? '' : ' FOR UPDATE'}`, [id]);
  if (!now || (scope !== undefined && now.owner_id !== scope)) return false;
  return !(model.publishable && !opts.canPublish && now.status !== seen.status);
}

export async function updateRecord(conn: DatabaseConnection, slug: string, id: string, input: unknown, opts: RecordWriteOptions = {}): Promise<ModelRecord | null> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const [exists] = await sqlFor(conn).all(`SELECT * FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  const scope = ownerScope(model, opts);
  if (!exists || (scope !== undefined && exists.owner_id !== scope)) return null;
  const data = await validateRecord(conn, model, input, true, opts, id);
  if (model.publishable) refuseUnpublishable(model, exists.status, data.status, opts);
  const scalar = model.fields.filter((f) => hasColumn(f) && data[f.name] !== undefined);
  const status = model.publishable && data.status !== undefined ? ['status'] : [];
  const changed = await inTransaction(conn, async (sql) => {
    // The checks above ran before this write: look again, under the row lock, that the record is still the one that was checked.
    if (!(await stillChecked(sql, conn, model, id, exists, scope, opts))) return false;
    await sql
      .run(
        `UPDATE ${quote(tableName(model.slug))} SET ${['updated_at', ...status, ...scalar.map((f) => f.name)].map((c) => `${quote(c)} = ?`).join(', ')} WHERE id = ?`,
        [new Date().toISOString(), ...status.map(() => data.status), ...scalar.map((f) => toDb(f, data[f.name], conn)), id]
      )
      .catch(uniqueConflict);
    await writeLinks(sql, conn, model, id, data);
    return true;
  });
  if (!changed) return null;
  announce('record_updated', model.slug, id, exists.owner_id, opts.silent);
  return getRecord(conn, model.slug, id);
}

/**
 * Changes one number field by `delta` in one step: the row is locked, read, checked against `min` (default 0) and written
 * inside one transaction, so two callers at the same moment (even from two processes) cannot overwrite each other's count.
 * Returns null when the record does not exist; `applied: false` (nothing written) when the field is empty or the result would
 * fall below `min`.
 */
export async function adjustRecordNumber(
  conn: DatabaseConnection,
  slug: string,
  id: string,
  field: string,
  delta: number,
  opts: { min?: number; silent?: boolean } = {}
): Promise<{ applied: boolean; record: ModelRecord } | null> {
  const model = await requireModel(conn, slug);
  const def = model.fields.find((f) => f.name === field);
  if (!def || def.type !== 'number' || !hasColumn(def)) throw new Error(`"${field}" is not a number field of ${slug}.`);
  const min = opts.min ?? 0;
  if (!Number.isFinite(delta) || !Number.isFinite(min)) throw new Error('The change and the limit must be numbers.');
  const { quote } = dialectDdl(conn.dialect);
  const table = quote(tableName(model.slug));
  const outcome = await inTransaction(conn, async (sql) => {
    const [row] = await sql.all(`SELECT * FROM ${table} WHERE id = ?${conn.sqlite ? '' : ' FOR UPDATE'}`, [id]);
    if (!row) return null;
    const current = row[field] === null || row[field] === undefined ? null : Number(row[field]);
    if (current === null || !Number.isFinite(current) || current + delta < min) return { applied: false, owner: row.owner_id };
    await sql.run(`UPDATE ${table} SET ${quote('updated_at')} = ?, ${quote(field)} = ? WHERE id = ?`, [new Date().toISOString(), toDb(def, current + delta, conn), id]);
    return { applied: true, owner: row.owner_id };
  });
  if (!outcome) return null;
  if (outcome.applied) announce('record_updated', model.slug, id, outcome.owner as string | null, opts.silent);
  return { applied: outcome.applied, record: (await getRecord(conn, model.slug, id))! };
}

export async function deleteRecord(conn: DatabaseConnection, slug: string, id: string, opts: { actor?: ModelActor | null; silent?: boolean } = {}): Promise<boolean> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const [exists] = await sql.all(`SELECT * FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  const scope = ownerScope(model, opts);
  if (!exists || (scope !== undefined && exists.owner_id !== scope)) return false;
  const gone = await inTransaction(conn, async (tx) => {
    if (!(await stillChecked(tx, conn, model, id, exists, scope, { canPublish: true }))) return false;
    await tx.run(`DELETE FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
    return true;
  });
  if (!gone) return false;
  announce('record_deleted', model.slug, id, exists.owner_id, opts.silent);
  return true;
}

/** `.d.ts` source for all models (`mayo generate:types`). */
export function modelTypesSource(models: ModelDefinition[]): string {
  const tsType = (f: ModelField, computed: Map<string, ExprType>): string => {
    if (f.type === 'computed') {
      const t = computed.get(f.name);
      return t === 'any' || !t ? 'unknown' : t;
    }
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
      case 'multiselect':
        return `Array<${f.options!.map((o) => JSON.stringify(o)).join(' | ')}>`;
      default:
        return 'string';
    }
  };
  const pascal = (slug: string) => slug.split('_').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
  const lines = ['/* Generated by `mayo generate:types` from the Model Builder. Do not edit. */', ''];
  for (const m of models) {
    lines.push(`/** ${m.label.replace(/\*\//g, '* /')} (REST: /api/v1/models/${m.slug}) */`, `export interface ${pascal(m.slug)} {`);
    lines.push('  id: string;', '  created_at: string;', '  updated_at: string;');
    if (m.publishable) lines.push("  status: 'draft' | 'published';");
    if (m.ownerOnly) lines.push('  owner_id: string | null;');
    const computed = computedTypes(m);
    for (const f of m.fields) {
      const type = tsType(f, computed);
      if (f.type === 'computed') lines.push(`  /** Computed (read only): ${f.expression!.replace(/\*\//g, '* /')} */`);
      lines.push(`  ${f.type === 'computed' ? 'readonly ' : ''}${f.name}: ${type}${f.required || f.type === 'manyToMany' || f.type === 'multiselect' || type === 'unknown' ? '' : ' | null'};`);
    }
    lines.push('}', '');
  }
  lines.push('export interface MayoModels {');
  for (const m of models) lines.push(`  ${m.slug}: ${pascal(m.slug)};`);
  lines.push('}', '');
  return lines.join('\n');
}
