/**
 * @module services/schema/model-service.ts
 * @description Model Builder: model definitions (stored in `mayo_models`), real per-model tables
 * changed through generated DDL (each change recorded with its SHA-256 in `mayo_model_changes`),
 * per-model RBAC permissions, and record CRUD with server-side validation.
 *
 * Both bookkeeping tables are created at runtime (like `mayo_site_migrations`), so no core
 * migration is needed. All raw SQL takes identifiers from validated names only and values as parameters.
 */

import { plainValidationMessage } from '../../http/validation-message.js';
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
import { etagOf, etagStrongMatches } from '../../http/etag.js';
import { compileComputedFields, evaluateExpression, expressionRefs, parseExpression, type ExprType } from './model-expression.js';
import {
  builtinExprTypes,
  dialectDdl,
  hasColumn,
  isValidDateOnly,
  joinTableName,
  ModelInputSchema,
  isSafeTypeConversion,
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
/** Private fields (task 150): only model:<slug>:update holders see/write them. No actor key = site-internal call. */
export function canSeePrivateFields(model: ModelDefinition, opts: { actor?: ModelActor | null }): boolean {
  if (!('actor' in opts)) return true;
  const actor = opts.actor;
  return Boolean(actor && (actor.roleId === 'super-admin' || actor.permissions.includes(modelPermission(model.slug, 'update'))));
}
export function privateFieldNames(model: ModelDefinition): Set<string> {
  const priv = new Set(model.fields.filter((f) => f.access === 'private').map((f) => f.name));
  // A computed field reading a private field would leak it: hide dependents too.
  return priv.size ? withDependentComputed(model, priv) : priv;
}
function stripPrivate(model: ModelDefinition, record: ModelRecord, opts: { actor?: ModelActor | null }): ModelRecord {
  if (canSeePrivateFields(model, opts)) return record;
  const hidden = privateFieldNames(model);
  if (!hidden.size) return record;
  const out: Row = { ...record };
  for (const name of hidden) delete out[name];
  return out as ModelRecord;
}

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
    // Per-table snapshot taken before every DDL change (task 149, migration 0039
    // creates the same table; this keeps runtime-created databases working).
    await sql.run(
      'CREATE TABLE IF NOT EXISTS mayo_model_snapshots (id VARCHAR(255) PRIMARY KEY, model TEXT NOT NULL, prev_definition TEXT, next_definition TEXT, rows_json TEXT, row_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, rolled_back_at TEXT)'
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
      plainValidationMessage(parsed.error.issues, 'Invalid model.'),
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
        : c.column && (c.kind === 'removeField' || c.kind === 'typeChange')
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

/** Snapshots are kept this long for `models:rollback` (task 149). */
export const MODEL_SNAPSHOT_RETENTION_DAYS = 30;
/** Above this size the snapshot records counts only and rollback refuses (full backup still taken). */
export const MODEL_SNAPSHOT_MAX_BYTES = 16 * 1024 * 1024;

interface SnapshotData {
  rowsJson: string | null;
  rowCount: number;
}

/** Reads the whole model table + join tables before DDL, so the change can be rolled back. */
async function captureSnapshot(conn: DatabaseConnection, prev: ModelDefinition | null): Promise<SnapshotData> {
  if (!prev) return { rowsJson: JSON.stringify({ rows: [], joins: {} }), rowCount: 0 };
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const rows = await sql.all(`SELECT * FROM ${quote(tableName(prev.slug))}`);
  const joins: Record<string, Row[]> = {};
  for (const f of prev.fields) {
    if (f.type === 'manyToMany') joins[f.name] = await sql.all(`SELECT * FROM ${quote(joinTableName(prev.slug, f.name))}`);
  }
  const rowsJson = JSON.stringify({ rows, joins });
  return { rowsJson: rowsJson.length <= MODEL_SNAPSHOT_MAX_BYTES ? rowsJson : null, rowCount: rows.length };
}

function conversionValueOk(field: ModelField, value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  const text = String(value);
  switch (field.type) {
    case 'number':
    case 'decimal':
      return Number.isFinite(Number(text));
    case 'boolean':
      return ['0', '1', 'true', 'false', 't', 'f', 'yes', 'no'].includes(text.toLowerCase());
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
    case 'url':
      try { return ['http:', 'https:'].includes(new URL(text).protocol); } catch { return false; }
    case 'slug':
      return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text);
    case 'date':
      return isValidDateOnly(text);
    case 'datetime':
      return !Number.isNaN(Date.parse(text));
    case 'select':
      return (field.options ?? []).includes(text);
    default:
      return true;
  }
}

/** Guided conversion guard (task 149): rows that cannot convert refuse the change, named by id. */
async function refuseIncompatibleConversions(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<void> {
  if (!prev || !next) return;
  const { quote } = dialectDdl(conn.dialect);
  const before = new Map(prev.fields.map((f) => [f.id, f]));
  for (const n of next.fields) {
    const f = before.get(n.id);
    if (!f || f.type === n.type || !isSafeTypeConversion(f.type, n.type)) continue;
    const rows = await sqlFor(conn).all(`SELECT ${quote('id')} AS id, ${quote(f.name)} AS v FROM ${quote(tableName(prev.slug))} WHERE ${quote(f.name)} IS NOT NULL`);
    const bad = rows.filter((r) => !conversionValueOk(n, r.v));
    if (bad.length > 0) {
      throw new SchemaError(
        'TYPE_CONVERSION_INCOMPATIBLE',
        `Field "${n.name}" cannot become ${n.type}: ${bad.length} record(s) hold values that do not convert. Fix or clear them first; nothing was changed.`,
        409,
        { field: n.name, from: f.type, to: n.type, total: bad.length, incompatible: bad.slice(0, 20).map((r) => ({ id: String(r.id), value: String(r.v).slice(0, 100) })) }
      );
    }
  }
}

export interface ModelChangeResult {
  /** Id of the recorded change; pass it to rollbackModelChange / `mayo models:rollback`. */
  changeId?: string;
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
  // Data blockers first, before any backup or DDL: MySQL/MariaDB commit DDL
  // statement by statement, so an over-long value must refuse the whole
  // change up front, never part-way through (or silently truncate).
  await refuseTooLongForKey(conn, prev, next);
  await refuseIncompatibleConversions(conn, prev, next);
  await refuseDuplicates(conn, prev, next);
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

  const changeId = randomUUID();
  const snapshot = plan.statements.length > 0 ? await captureSnapshot(conn, prev) : null;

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
        [changeId, next?.slug ?? prev!.slug, text, createHash('sha256').update(text).digest('hex'), backup, opts.actor ?? null, now]
      );
      const expires = new Date(Date.now() + MODEL_SNAPSHOT_RETENTION_DAYS * 86_400_000).toISOString();
      await sql.run(
        'INSERT INTO mayo_model_snapshots (id, model, prev_definition, next_definition, rows_json, row_count, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [changeId, next?.slug ?? prev!.slug, prev ? JSON.stringify(prev) : null, next ? JSON.stringify(next) : null, snapshot?.rowsJson ?? null, snapshot?.rowCount ?? 0, now, expires]
      );
      await sql.run('DELETE FROM mayo_model_snapshots WHERE expires_at < ? AND rolled_back_at IS NULL', [now]);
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
  return { model: next, statements: plan.statements, backup, ...(plan.statements.length > 0 ? { changeId } : {}) };
}

/**
 * A new unique index over duplicate values would fail half-way through the change on MySQL
 * (no transactional DDL), so check the data first on every engine.
 */
async function duplicateBlocker(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<string | null> {
  if (!prev || !next) return null;
  const { quote } = dialectDdl(conn.dialect);
  const before = new Map(prev.fields.map((f) => [f.id, f]));
  for (const n of next.fields) {
    const f = before.get(n.id);
    if (!n.unique || !f || f.unique || f.type === 'manyToMany') continue;
    const col = quote(f.name);
    const [dup] = await sqlFor(conn).all(
      `SELECT ${col} AS v FROM ${quote(tableName(prev.slug))} WHERE ${col} IS NOT NULL GROUP BY ${col} HAVING COUNT(*) > 1 LIMIT 1`
    );
    if (dup) return `Field "${n.name}" has duplicate values, so it cannot be unique.`;
  }
  return null;
}

async function refuseDuplicates(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<void> {
  const blocker = await duplicateBlocker(conn, prev, next);
  if (blocker) throw new SchemaError('SCHEMA_CHANGE_FAILED', `The database refused the change, nothing was changed: ${blocker}`, 409);
}

/**
 * On MySQL/MariaDB a text column that becomes unique or indexed is first turned into
 * VARCHAR(255); a longer existing value would fail (or, on MariaDB's default sql_mode,
 * silently truncate) part-way through, and MySQL DDL is not transactional, so refuse
 * before any statement runs. A field gaining unique *or* index is checked even when it
 * already had the other flag, and when a type conversion lands it in a key column.
 */
export async function tooLongBlocker(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<string | null> {
  if (!prev || !next || conn.dialect !== 'mysql') return null;
  const { quote } = dialectDdl(conn.dialect);
  // Stored as text and turned into VARCHAR(255) when unique/indexed (see columnType).
  const textLike = new Set(['text', 'slug', 'email', 'url', 'select', 'date', 'datetime', 'media']);
  const before = new Map(prev.fields.map((f) => [f.id, f]));
  for (const n of next.fields) {
    const f = before.get(n.id);
    const gainsKey = Boolean(n.unique && !f?.unique) || Boolean(n.index && !f?.index);
    if (!f || !gainsKey || (!textLike.has(f.type) && !textLike.has(n.type))) continue;
    const col = quote(f.name);
    const [long] = await sqlFor(conn).all(
      `SELECT 1 AS x FROM ${quote(tableName(prev.slug))} WHERE ${col} IS NOT NULL AND CHAR_LENGTH(${col}) > ${MYSQL_KEY_LENGTH} LIMIT 1`
    );
    if (long) {
      return `Field "${n.name}" has values longer than ${MYSQL_KEY_LENGTH} characters, so it cannot be ${n.unique ? 'unique' : 'indexed'} on MySQL. Shorten those values first; nothing was changed.`;
    }
  }
  return null;
}

async function refuseTooLongForKey(conn: DatabaseConnection, prev: ModelDefinition | null, next: ModelDefinition | null): Promise<void> {
  const blocker = await tooLongBlocker(conn, prev, next);
  if (blocker) throw new SchemaError('SCHEMA_CHANGE_FAILED', blocker, 409);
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

export interface ModelPlanBlocker {
  code: string;
  message: string;
}

export interface ModelUpdatePlan {
  slug: string;
  nextSlug: string;
  recordCount: number;
  /** DDL the update would run, in order. Empty when nothing structural changes or a blocker stops it. */
  statements: string[];
  /** Destructive steps with the number of rows holding data in each. */
  destructive: Array<{ kind: DestructiveChange['kind']; description: string; rowsAffected: number }>;
  /** True when applying needs confirm: true (and takes a backup first). */
  requiresConfirm: boolean;
  /** Reasons the update would be refused today; empty means it can be applied. */
  blockers: ModelPlanBlocker[];
}

/**
 * Dry run of updateModel (task 149): the same validation, DDL plan, impact
 * counts and refusal checks, but nothing is applied, backed up or recorded.
 * Refusals that updateModel throws become `blockers` here, so an admin screen
 * can show every problem at once before anyone confirms.
 */
export async function planModelUpdate(
  conn: DatabaseConnection,
  slug: string,
  input: ModelInput | unknown
): Promise<ModelUpdatePlan> {
  const prev = await requireModel(conn, slug);
  const blockers: ModelPlanBlocker[] = [];
  const add = (code: string, message: string) => blockers.push({ code, message });
  if (prev.file) {
    const owner = prev.file.startsWith('plugin:') ? `the plugin "${prev.file.slice(7)}". Update the plugin instead` : `${prev.file}. Edit that file instead`;
    add('CODE_OWNED', `Model '${prev.slug}' is defined in ${owner}.`);
  }
  let next: ModelDefinition;
  try {
    next = parseInput(input);
  } catch (err) {
    if (err instanceof SchemaError) add(err.code, err.message);
    else add('VALIDATION_ERROR', err instanceof Error ? err.message : String(err));
    const prevById = new Map(prev.fields.map((f) => [f.id, f]));
    for (const f of (input as { fields?: Array<{ id?: string; type?: string; name?: string }> }).fields ?? []) {
      const old = f.id ? prevById.get(f.id) : undefined;
      if (old && f.type && f.type !== old.type) add('UNSUPPORTED_CHANGE', `Field "${old.name}" cannot change type from ${old.type} to ${f.type}.`);
      if (f.id && !old && !blockers.some((b) => b.message.includes(f.id!))) add('VALIDATION_ERROR', `Unknown field id '${f.id}'. Leave id out for new fields.`);
    }
    return { slug: prev.slug, nextSlug: prev.slug, recordCount: await countRows(conn, prev.slug), statements: [], destructive: [], requiresConfirm: false, blockers };
  }
  const known = new Set(prev.fields.map((f) => f.id));
  for (const f of (input as { fields?: Array<{ id?: string }> }).fields ?? []) {
    if (f.id && !known.has(f.id)) add('VALIDATION_ERROR', `Unknown field id '${f.id}'. Leave id out for new fields.`);
  }
  const renamed = prev.slug !== next.slug;
  if (renamed && WP_RESERVED_SLUGS.has(next.slug)) {
    add('VALIDATION_ERROR', `'${next.slug}' is a WordPress REST API name (/wp-json/wp/v2/${next.slug}). Pick another model slug.`);
  }
  if (renamed && (await getModel(conn, next.slug))) add('MODEL_ALREADY_EXISTS', `Model '${next.slug}' already exists.`);
  if (renamed) for (const f of next.fields) if (f.target === prev.slug) f.target = next.slug;
  for (const f of next.fields) {
    if (f.target && f.target !== prev.slug && f.target !== next.slug && !(await getModel(conn, f.target))) {
      add('VALIDATION_ERROR', `Relation "${f.name}" points to unknown model '${f.target}'.`);
    }
  }
  let statements: string[] = [];
  let destructive: ModelUpdatePlan['destructive'] = [];
  try {
    const plan = planModelChange(prev, next, conn.dialect);
    statements = plan.statements;
    destructive = await measureImpact(conn, plan.destructive).then((impact) =>
      plan.destructive.map((c, i) => ({ kind: c.kind, description: c.description, rowsAffected: impact[i]?.rowsAffected ?? 0 }))
    );
  } catch (err) {
    add('UNSUPPORTED_CHANGE', err instanceof Error ? err.message : String(err));
  }
  try { await refuseIncompatibleConversions(conn, prev, next); } catch (err) { add('UNSUPPORTED_CHANGE', err instanceof Error ? err.message : String(err)); }
  const dup = await duplicateBlocker(conn, prev, next);
  if (dup) add('SCHEMA_CHANGE_FAILED', dup);
  const long = await tooLongBlocker(conn, prev, next);
  if (long) add('SCHEMA_CHANGE_FAILED', long);
  return {
    slug: prev.slug,
    nextSlug: next.slug,
    recordCount: await countRows(conn, prev.slug),
    statements,
    destructive,
    requiresConfirm: destructive.length > 0,
    blockers,
  };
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


export interface ModelSnapshotRecord {
  /** Same id as the change in mayo_model_changes: the rollback handle. */
  id: string;
  model: string;
  rowCount: number;
  /** False when the table was too large to snapshot; rollback then refuses. */
  restorable: boolean;
  createdAt: string;
  expiresAt: string;
  rolledBackAt: string | null;
}

export async function listModelSnapshots(conn: DatabaseConnection, slug?: string): Promise<ModelSnapshotRecord[]> {
  const sql = await ensureTables(conn);
  const rows = slug
    ? await sql.all('SELECT * FROM mayo_model_snapshots WHERE model = ? ORDER BY created_at, id', [slug])
    : await sql.all('SELECT * FROM mayo_model_snapshots ORDER BY created_at, id');
  return rows.map((r) => ({
    id: String(r.id),
    model: String(r.model),
    rowCount: Number(r.row_count ?? 0),
    restorable: r.rows_json !== null && r.rows_json !== undefined,
    createdAt: String(r.created_at),
    expiresAt: String(r.expires_at),
    rolledBackAt: (r.rolled_back_at as string | null) ?? null,
  }));
}

export interface ModelRollbackResult {
  model: ModelDefinition | null;
  restoredRows: number;
  /** The snapshot taken before the rollback itself, so the rollback can be undone. */
  changeId?: string;
}

/**
 * Rolls one model change back (task 149): restores the definition and the exact
 * rows captured before it. Only the latest change of a model can roll back
 * (older snapshots would silently drop newer schema), the snapshot must be
 * unexpired and restorable, and `confirm: true` is required — a full backup
 * and a fresh snapshot are taken first, so the rollback itself is undoable.
 */
export async function rollbackModelChange(
  conn: DatabaseConnection,
  changeId: string,
  opts: { confirm?: boolean; actor?: string } = {}
): Promise<ModelRollbackResult> {
  if (!opts.confirm) {
    throw new SchemaError('CONFIRMATION_REQUIRED', 'Rolling back replaces the model definition and its records with the snapshot. Confirm to continue; a backup is taken first.', 409);
  }
  const sql = await ensureTables(conn);
  const [snap] = await sql.all('SELECT * FROM mayo_model_snapshots WHERE id = ?', [changeId]);
  if (!snap) throw new SchemaError('SNAPSHOT_NOT_FOUND', `No model snapshot '${changeId}'. See: mayo models:snapshots`, 404);
  if (snap.rolled_back_at) throw new SchemaError('ALREADY_ROLLED_BACK', 'This change was already rolled back.', 409);
  if (String(snap.expires_at) < new Date().toISOString()) {
    throw new SchemaError('SNAPSHOT_EXPIRED', `This snapshot expired on ${String(snap.expires_at)} (kept ${MODEL_SNAPSHOT_RETENTION_DAYS} days). Restore the full backup instead.`, 409);
  }
  if (snap.rows_json === null || snap.rows_json === undefined) {
    throw new SchemaError('SNAPSHOT_TOO_LARGE', 'This table was too large to snapshot, so it cannot roll back. Restore the full backup taken before the change instead.', 409);
  }
  const prev = snap.prev_definition ? (JSON.parse(String(snap.prev_definition)) as ModelDefinition) : null;
  const next = snap.next_definition ? (JSON.parse(String(snap.next_definition)) as ModelDefinition) : null;
  const modelSlug = next?.slug ?? prev!.slug;
  const [latest] = await sql.all('SELECT id FROM mayo_model_changes WHERE model = ? ORDER BY applied_at DESC, id DESC LIMIT 1', [modelSlug]);
  // A rename records under the new slug; the pre-rename history sits under the old one.
  if (latest && String(latest.id) !== changeId) {
    throw new SchemaError('ROLLBACK_NOT_LATEST', 'Only the latest change of a model can roll back. Roll back the newer change first.', 409, { latestChangeId: String(latest.id) });
  }
  const current = next ? await getModel(conn, next.slug) : null;
  if (next && !current) throw new SchemaError('MODEL_NOT_FOUND', `Model '${next.slug}' no longer exists, so this change cannot roll back.`, 409);
  if (prev?.file || current?.file) {
    throw new SchemaError('CODE_OWNED', 'This model is defined in code; change its file instead of rolling back.', 409);
  }
  const data = JSON.parse(String(snap.rows_json)) as { rows: Row[]; joins: Record<string, Row[]> };

  // Relations pointing at records that no longer exist would fail mid-restore: refuse first.
  if (prev) {
    const { quote } = dialectDdl(conn.dialect);
    for (const f of prev.fields) {
      if (f.type !== 'belongsTo' || !f.target || f.target === prev.slug) continue;
      const wanted = [...new Set(data.rows.map((r) => r[f.name]).filter((v) => v !== null && v !== undefined).map(String))];
      if (wanted.length === 0) continue;
      const found = await sql.all(
        `SELECT ${quote('id')} AS id FROM ${quote(tableName(f.target))} WHERE ${quote('id')} IN (${wanted.map(() => '?').join(', ')})`,
        wanted
      );
      if (found.length < wanted.length) {
        throw new SchemaError('ROLLBACK_TARGET_MISSING', `Snapshot records point at ${wanted.length - found.length} '${f.target}' record(s) that no longer exist. Restore those first.`, 409);
      }
    }
  }

  // Row replacement is destructive even when the DDL is not: always back up first.
  if (current ?? prev) await backupBefore(conn, (current ?? prev)!);
  const applied = await applyChange(conn, current, prev, { confirm: true, actor: opts.actor });
  let restoredRows = 0;
  if (prev) {
    const { quote } = dialectDdl(conn.dialect);
    const columns = [
      'id', 'created_at', 'updated_at',
      ...(prev.publishable ? ['status'] : []),
      ...(prev.ownerOnly ? ['owner_id'] : []),
      ...prev.fields.filter(hasColumn).map((f) => f.name),
    ];
    await inTransaction(conn, async (tx) => {
      for (const f of prev.fields) {
        if (f.type === 'manyToMany') await tx.run(`DELETE FROM ${quote(joinTableName(prev.slug, f.name))}`);
      }
      await tx.run(`DELETE FROM ${quote(tableName(prev.slug))}`);
      for (const row of data.rows) {
        const present = columns.filter((c) => c in row);
        await tx.run(
          `INSERT INTO ${quote(tableName(prev.slug))} (${present.map(quote).join(', ')}) VALUES (${present.map(() => '?').join(', ')})`,
          present.map((c) => row[c] ?? null)
        );
        restoredRows += 1;
      }
      for (const f of prev.fields) {
        if (f.type !== 'manyToMany') continue;
        for (const link of data.joins[f.name] ?? []) {
          await tx.run(
            `INSERT INTO ${quote(joinTableName(prev.slug, f.name))} (${quote('source_id')}, ${quote('target_id')}) VALUES (?, ?)`,
            [link.source_id, link.target_id]
          );
        }
      }
    });
  }
  await sql.run('UPDATE mayo_model_snapshots SET rolled_back_at = ? WHERE id = ?', [new Date().toISOString(), changeId]);
  return { model: prev, restoredRows, ...(applied.changeId ? { changeId: applied.changeId } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Records

export type ModelRecord = Record<string, unknown> & { id: string; created_at: string; updated_at: string };

const SLUG_VALUE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DECIMAL_RE = /^-?\d{1,18}(?:\.\d{1,12})?$/;
const SEARCHABLE = new Set(['text', 'richtext', 'slug', 'email', 'url', 'select']);
/** Query-string keys of the list endpoint that are not filters. */
export const RESERVED_QUERY = new Set(['page', 'limit', 'search', 'sort', 'include', 'fields', 'cursor']);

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
      return z.string().min(1).max(MYSQL_KEY_LENGTH); // an address; storage on another host makes it long
    case 'belongsTo':
      return z.string().min(1).max(100);
    case 'json':
      return z.json();
    case 'manyToMany':
      return z.array(z.string().min(1).max(100)).max(1000).transform((ids) => [...new Set(ids)]);
    case 'repeater': {
      const shape: Record<string, z.ZodType> = {};
      for (const sub of f.subFields ?? []) {
        const base =
          sub.type === 'number' ? z.number().finite()
          : sub.type === 'boolean' ? z.boolean()
          : sub.type === 'date' ? z.string().refine(isValidDateOnly, 'Must be a date as YYYY-MM-DD.')
          : sub.type === 'select' ? z.enum(sub.options as [string, ...string[]])
          : sub.type === 'email' ? z.string().max(254).pipe(z.email())
          : sub.type === 'url' ? z.string().max(2000).pipe(z.url({ protocol: /^https?$/ }))
          : z.string().max(10_000);
        shape[sub.name] = sub.required ? base : base.nullable().optional();
      }
      const row = z.object(shape).strict();
      const arr = z.array(row).max(100);
      return f.required ? arr.refine((v) => v.length > 0, 'Add at least one row.') : arr;
    }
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
  if (f.type === 'json' || f.type === 'multiselect' || f.type === 'repeater') return JSON.stringify(v);
  if (f.type === 'richtext') return sanitizePluginHtml(String(v));
  return v;
}

function fromDb(f: ModelField, v: unknown, dialect: DatabaseConnection['dialect']): unknown {
  if (v === null || v === undefined) return f.type === 'multiselect' || f.type === 'repeater' ? [] : null;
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
    case 'repeater': {
      if (Array.isArray(v)) return v;
      try { const parsed = JSON.parse(String(v)) as unknown; return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    case 'multiselect': {
      if (Array.isArray(v)) return v;
      try { const parsed = JSON.parse(String(v)) as unknown; return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    default:
      return v;
  }
}

async function loadRecords(conn: DatabaseConnection, model: ModelDefinition, rows: Row[], txSql?: Sql): Promise<ModelRecord[]> {
  const { quote } = dialectDdl(conn.dialect);
  const sql = txSql ?? sqlFor(conn);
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
  /** Cursor paging (task 140): '' starts, then pass pagination.nextCursor. Keyset on created_at/updated_at/id sorts only. */
  cursor?: string;
}

const CURSOR_SORTS = new Set(['created_at', 'updated_at', 'id']);
export function encodeListCursor(sort: string, value: string, id: string): string {
  return Buffer.from(JSON.stringify({ s: sort, v: value, id }), 'utf8').toString('base64url');
}
export function decodeListCursor(raw: string): { s: string; v: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { s?: unknown; v?: unknown; id?: unknown };
    if (typeof parsed.s !== 'string' || typeof parsed.v !== 'string' || typeof parsed.id !== 'string' || !parsed.id) throw new Error('bad');
    return { s: parsed.s, v: parsed.v, id: parsed.id };
  } catch {
    throw new SchemaError('VALIDATION_ERROR', 'That cursor is not valid. Start again without a cursor.', 400,
      [{ path: 'cursor', message: 'Malformed cursor.' }]);
  }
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

export async function listRecords(conn: DatabaseConnection, slug: string, q: ListRecordsQuery = {}): Promise<{ items: ModelRecord[]; total: number; page: number; limit: number; nextCursor: string | null }> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const fields = new Map(model.fields.map((f) => [f.name, f]));
  const where: string[] = [];
  const params: unknown[] = [];

  if (!canSeePrivateFields(model, q)) {
    const hidden = privateFieldNames(model);
    for (const key of Object.keys(q.filters ?? {})) {
      if (hidden.has(key.split('.')[0]!)) throw new SchemaError('VALIDATION_ERROR', `Unknown filter "${key}".`, 400);
    }
    if (q.sort && hidden.has(q.sort.replace(/^-/, ''))) throw new SchemaError('VALIDATION_ERROR', 'Cannot sort by that field.', 400);
    if (q.fields?.some((n) => hidden.has(n))) throw new SchemaError('VALIDATION_ERROR', 'Unknown field in fields list.', 400);
  }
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
    } else if (f?.type === 'json' || f?.type === 'richtext' || f?.type === 'multiselect' || f?.type === 'repeater') {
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
  const searchable = model.fields.filter((f) => SEARCHABLE.has(f.type) && (canSeePrivateFields(model, q) || f.access !== 'private'));
  if (search && searchable.length > 0) {
    where.push(`(${searchable.map((f) => `LOWER(${quote(f.name)}) LIKE ? ESCAPE '!'`).join(' OR ')})`);
    for (let i = 0; i < searchable.length; i++) params.push(likePattern(search));
  }

  let order = `${quote('created_at')} DESC`;
  let sortName = 'created_at';
  let sortDesc = true;
  if (q.sort) {
    const desc = q.sort.startsWith('-');
    const name = desc ? q.sort.slice(1) : q.sort;
    const f = fields.get(name);
    if (f?.type === 'computed') throw new SchemaError('VALIDATION_ERROR', `Cannot sort by "${name}": it is a computed field.`, 400);
    const sortable = f ? !['manyToMany', 'json', 'richtext', 'multiselect', 'repeater'].includes(f.type) : builtinColumns(model).includes(name);
    if (!sortable) throw new SchemaError('VALIDATION_ERROR', `Cannot sort by "${name}".`, 400);
    order = `${quote(name)} ${desc ? 'DESC' : 'ASC'}`;
    sortName = name;
    sortDesc = desc;
  }
  const sortSpec = `${sortDesc ? '-' : ''}${sortName}`;
  const cursorMode = q.cursor !== undefined;
  if (cursorMode) {
    if (!CURSOR_SORTS.has(sortName)) {
      throw new SchemaError('VALIDATION_ERROR', 'Cursor paging works with sort on created_at, updated_at or id. Use page paging for other sorts.', 400,
        [{ path: 'cursor', message: `Sort "${sortSpec}" cannot be used with a cursor.` }]);
    }
    if (q.cursor) {
      const cur = decodeListCursor(q.cursor);
      if (cur.s !== sortSpec) {
        throw new SchemaError('VALIDATION_ERROR', 'That cursor was made for a different sort. Start again without a cursor.', 400,
          [{ path: 'cursor', message: `Cursor sort "${cur.s}" does not match "${sortSpec}".` }]);
      }
      const cmp = sortDesc ? '<' : '>';
      where.push(`(${quote(sortName)} ${cmp} ? OR (${quote(sortName)} = ? AND ${quote('id')} > ?))`);
      params.push(cur.v, cur.v, cur.id);
    }
  }

  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 20) || 20));
  const table = quote(tableName(model.slug));
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const sql = sqlFor(conn);
  // In cursor mode the total counts what is left after the cursor, not the whole list.
  const [countRow] = await sql.all(`SELECT COUNT(*) AS n FROM ${table}${whereSql}`, params);
  const rows = await sql.all(`SELECT * FROM ${table}${whereSql} ORDER BY ${order}, ${quote('id')} ASC LIMIT ? OFFSET ?`, [
    ...params,
    cursorMode ? limit + 1 : limit,
    cursorMode ? 0 : (page - 1) * limit,
  ]);
  const hasMore = cursorMode && rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = (await loadRecords(conn, model, pageRows)).map((r) => stripPrivate(model, projectFields(model, r, q.fields), q));
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? encodeListCursor(sortSpec, String(last[sortName]), String(last.id)) : null;
  return { items, total: Number(countRow?.n ?? 0), page, limit, nextCursor };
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
  if (!canSeePrivateFields(model, opts) && opts.fields?.some((n) => privateFieldNames(model).has(n))) {
    throw new SchemaError('VALIDATION_ERROR', 'Unknown field in fields list.', 400);
  }
  const [record] = await loadRecords(conn, model, rows);
  if (opts.withRelated) record!._related = await hasMany(conn, model.slug, record!.id, opts);
  return stripPrivate(model, projectFields(model, record!, opts.fields), opts);
}

/**
 * hasMany: ids of records in other models whose belongsTo field points at this record.
 * The same limits as reading those records apply (tasks 150/151): a model the caller
 * cannot read is not named at all, a private belongsTo field stays hidden, and a
 * publishable model contributes only its published records to readers without update.
 * Site-internal calls (no `actor` key) see everything, as before.
 */
async function hasMany(conn: DatabaseConnection, slug: string, id: string, opts: { actor?: ModelActor | null }): Promise<Record<string, Record<string, string[]>>> {
  const { quote } = dialectDdl(conn.dialect);
  const out: Record<string, Record<string, string[]>> = {};
  for (const m of await listModels(conn)) {
    if ('actor' in opts && !canAccessModel(m, opts.actor, 'read')) continue;
    for (const f of m.fields) {
      if (f.type !== 'belongsTo' || f.target !== slug) continue;
      if (!canSeePrivateFields(m, opts) && privateFieldNames(m).has(f.name)) continue;
      const scope = ownerScope(m, opts);
      const publishedOnly = 'actor' in opts && publishedOnlyFor(m, opts.actor);
      const rows = await sqlFor(conn).all(
        `SELECT id FROM ${quote(tableName(m.slug))} WHERE ${quote(f.name)} = ?${scope === undefined ? '' : ` AND ${quote('owner_id')} = ?`}${publishedOnly ? ` AND ${quote('status')} = 'published'` : ''} ORDER BY id`,
        scope === undefined ? [id] : [id, scope]
      );
      (out[m.slug] ??= {})[f.name] = rows.map((r) => String(r.id));
    }
  }
  return out;
}

async function validateRecord(conn: DatabaseConnection, model: ModelDefinition, input: unknown, partial: boolean, who: { actor?: ModelActor | null }, selfId?: string): Promise<Row> {
  if ('actor' in who && !canSeePrivateFields(model, who) && input && typeof input === 'object') {
    const touched = model.fields.filter((f) => f.access === 'private' && Object.hasOwn(input, f.name));
    if (touched.length > 0) {
      throw new SchemaError('AUTH_FORBIDDEN', `Private field(s) need the ${modelPermission(model.slug, 'update')} permission.`, 403,
        touched.map((f) => ({ path: f.name, message: 'This field is private.' })));
    }
  }
  const computed = model.fields.filter((f) => f.type === 'computed' && input && typeof input === 'object' && Object.hasOwn(input, f.name));
  if (computed.length > 0) {
    throw new SchemaError(
      'VALIDATION_ERROR',
      'Some fields are invalid.',
      422,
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
      422,
      parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code }))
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
    throw new SchemaError(unique ? 'UNIQUE_VIOLATION' : 'VALIDATION_ERROR', 'Some fields are invalid.', unique ? 409 : 422, issues);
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
  /** If-Match ETag: checked again inside the write transaction (task 141); mismatch = 412, nothing written. */
  ifMatch?: string;
}

/** Canonical record for ETag comparison, read through the transaction's own connection. */
async function canonicalInTx(sql: Sql, conn: DatabaseConnection, model: ModelDefinition, id: string): Promise<ModelRecord | null> {
  const { quote } = dialectDdl(conn.dialect);
  const rows = await sql.all(`SELECT * FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  if (!rows[0]) return null;
  const [record] = await loadRecords(conn, model, rows, sql);
  return record ?? null;
}
async function checkIfMatch(sql: Sql, conn: DatabaseConnection, model: ModelDefinition, id: string, ifMatch?: string): Promise<void> {
  if (!ifMatch) return;
  const current = await canonicalInTx(sql, conn, model, id);
  if (!current || !etagStrongMatches(ifMatch, etagOf(current))) {
    throw new SchemaError('PRECONDITION_FAILED', 'This record changed since you read it. Read it again and retry.', 412);
  }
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
  const created = (await getRecord(conn, model.slug, id, 'actor' in opts ? { actor: opts.actor } : {}))!;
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
    await checkIfMatch(sql, conn, model, id, opts.ifMatch);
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
  return getRecord(conn, model.slug, id, 'actor' in opts ? { actor: opts.actor } : {});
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

export async function deleteRecord(conn: DatabaseConnection, slug: string, id: string, opts: { actor?: ModelActor | null; silent?: boolean; ifMatch?: string } = {}): Promise<boolean> {
  const model = await requireModel(conn, slug);
  const { quote } = dialectDdl(conn.dialect);
  const sql = sqlFor(conn);
  const [exists] = await sql.all(`SELECT * FROM ${quote(tableName(model.slug))} WHERE id = ?`, [id]);
  const scope = ownerScope(model, opts);
  if (!exists || (scope !== undefined && exists.owner_id !== scope)) return false;
  // Per-relation onDelete (task 151), enforced here so it also holds on tables
  // created before the rule was set: restrict refuses, cascade removes the
  // pointing records, set-null (default) clears the reference.
  const incoming: Array<{ model: ModelDefinition; field: ModelField }> = [];
  for (const m of await listModels(conn)) {
    for (const f of m.fields) if (f.type === 'belongsTo' && f.target === slug) incoming.push({ model: m, field: f });
  }
  for (const { model: m, field: f } of incoming) {
    if (f.onDelete !== 'restrict') continue;
    const [hit] = await sql.all(`SELECT id FROM ${quote(tableName(m.slug))} WHERE ${quote(f.name)} = ? LIMIT 1`, [id]);
    if (hit) throw new SchemaError('DELETE_RESTRICTED', `Records in "${m.slug}" still point at this record through "${f.name}". Remove or repoint them first.`, 409);
  }
  const gone = await inTransaction(conn, async (tx) => {
    if (!(await stillChecked(tx, conn, model, id, exists, scope, { canPublish: true }))) return false;
    await checkIfMatch(tx, conn, model, id, opts.ifMatch);
    for (const { model: m, field: f } of incoming) {
      if (f.onDelete === 'cascade') await tx.run(`DELETE FROM ${quote(tableName(m.slug))} WHERE ${quote(f.name)} = ?`, [id]);
      else if (f.onDelete !== 'restrict') await tx.run(`UPDATE ${quote(tableName(m.slug))} SET ${quote(f.name)} = NULL WHERE ${quote(f.name)} = ?`, [id]);
    }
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
      case 'repeater': {
        const sub = (f.subFields ?? []).map((x) => `${x.name}${x.required ? '' : '?'}: ${x.type === 'number' ? 'number' : x.type === 'boolean' ? 'boolean' : x.type === 'select' ? (x.options ?? []).map((o) => JSON.stringify(o)).join(' | ') : 'string'}${x.required ? '' : ' | null'}`).join('; ');
        return `Array<{ ${sub} }>`;
      }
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
      lines.push(`  ${f.type === 'computed' ? 'readonly ' : ''}${f.name}: ${type}${f.required || f.type === 'manyToMany' || f.type === 'multiselect' || f.type === 'repeater' || type === 'unknown' ? '' : ' | null'};`);
    }
    lines.push('}', '');
  }
  lines.push('export interface MayoModels {');
  for (const m of models) lines.push(`  ${m.slug}: ${pascal(m.slug)};`);
  lines.push('}', '');
  return lines.join('\n');
}
