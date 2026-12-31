/**
 * @module db/client.ts
 * @description SQLite + Drizzle ORM database client with Write-Ahead Logging (WAL) tuning.
 *
 * Related: TASK-102, architecture/database-design.md, architecture/scalability-and-performance.md
 */

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { is } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { getSiteDir } from '../config/paths.js';
import { createMysqlDatabase, type MysqlDatabaseConnection } from './mysql-client.js';
import * as mysqlSchema from './mysql-schema.js';
import { createPostgresDatabase, type PostgresDatabaseConnection } from './postgres-client.js';
import * as pgSchema from './pg-schema.js';
import * as schema from './schema.js';

export type MayoDB = BetterSQLite3Database<typeof schema>;

export interface DatabaseConnection {
  db: MayoDB;
  dialect: DatabaseDialect;
  sqlite?: Database.Database;
  postgres?: PostgresDatabaseConnection;
  mysql?: MysqlDatabaseConnection;
  close: () => void | Promise<void>;
}

function getDefaultDbPath(): string {
  return join(getSiteDir(), 'data', 'mayo.db');
}

// Stored on globalThis because the Astro SSR bundle carries its own copy of this module;
// a module-level variable would give it a second connection that closeDatabase() never closes.
const SINGLETON_KEY = Symbol.for('mayo.db.singleton');
const store = globalThis as typeof globalThis & { [SINGLETON_KEY]?: DatabaseConnection | null };

/**
 * Applies production-tuned SQLite PRAGMAs (WAL mode, busy timeout, foreign keys).
 * Note: `:memory:` databases do not support WAL journal_mode (SQLite returns 'memory').
 */
function configurePragmas(sqlite: Database.Database, isMemory: boolean): void {
  if (!isMemory) {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('wal_autocheckpoint = 1000');
  }
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('cache_size = -64000'); // 64MB page cache
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('foreign_keys = ON');
}

/**
 * Creates a new SQLite + Drizzle database connection.
 * Pass `':memory:'` for isolated unit/integration tests.
 */
export function createDatabase(dbPath: string = process.env.DATABASE_PATH ?? getDefaultDbPath()): DatabaseConnection {
  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const sqlite = new Database(dbPath);
  configurePragmas(sqlite, isMemory);

  const db = drizzle(sqlite, { schema });

  return {
    db,
    dialect: 'sqlite',
    sqlite,
    close: () => {
      if (sqlite.open) {
        sqlite.close();
      }
    },
  };
}

/**
 * Returns the shared singleton database connection for the server runtime.
 */
export function getDatabase(dbPath?: string): DatabaseConnection {
  if (store[SINGLETON_KEY]) return store[SINGLETON_KEY];
  const dialect = detectDatabaseDialect();
  if (dialect === 'sqlite') {
    return (store[SINGLETON_KEY] = createDatabase(dbPath));
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(`DATABASE_URL is required when DATABASE_CLIENT=${dialect}.`);
  }
  return (store[SINGLETON_KEY] = createServerDatabase(dialect, databaseUrl));
}

/**
 * Opens a PostgreSQL or MySQL database. Services migrate progressively through the async
 * adapter; keeping the public connection shape (`db` typed as the SQLite db) avoids a flag day.
 */
export function createServerDatabase(dialect: ServerDialect, databaseUrl: string): DatabaseConnection {
  if (dialect === 'mysql') {
    const mysql = createMysqlDatabase(databaseUrl);
    return { db: mysql.db as unknown as MayoDB, dialect, mysql, close: () => mysql.close() };
  }
  const postgres = createPostgresDatabase(databaseUrl);
  return { db: postgres.db as unknown as MayoDB, dialect, postgres, close: () => postgres.close() };
}

export type DatabaseDialect = 'sqlite' | 'postgres' | 'mysql';
export type ServerDialect = Exclude<DatabaseDialect, 'sqlite'>;

/**
 * Resolves active database dialect from environment configuration.
 * SQLite remains the zero-config default unless DATABASE_CLIENT or the DATABASE_URL scheme says otherwise.
 */
export function detectDatabaseDialect(
  env: { DATABASE_CLIENT?: string; DATABASE_URL?: string } = process.env
): DatabaseDialect {
  if (env.DATABASE_CLIENT === 'postgres' || env.DATABASE_CLIENT === 'mysql') return env.DATABASE_CLIENT;
  if (env.DATABASE_URL && /^postgres(ql)?:\/\//i.test(env.DATABASE_URL)) return 'postgres';
  if (env.DATABASE_URL && /^(mysql|mariadb):\/\//i.test(env.DATABASE_URL)) return 'mysql';
  return 'sqlite';
}

/**
 * Closes and resets the singleton database connection (primarily for graceful shutdown & tests).
 */
export function closeDatabase(): void {
  void closeDatabaseAndWait();
}

/** closeDatabase for shutdown: resolves once PostgreSQL and MySQL pools have closed. */
export async function closeDatabaseAndWait(): Promise<void> {
  const result = store[SINGLETON_KEY]?.close();
  store[SINGLETON_KEY] = null;
  await Promise.resolve(result).catch(() => undefined);
}

/** SQLite-only features (backups, FTS5 index, raw tools) need the raw handle; fail clearly on other engines. */
export function requireSqlite(connection: DatabaseConnection): Database.Database {
  if (!connection.sqlite) {
    throw new Error(`This feature needs SQLite; the active database is ${connection.dialect}.`);
  }
  return connection.sqlite;
}

const PG_SCHEMA_MAP = {
  roles: pgSchema.pgRoles,
  permissions: pgSchema.pgPermissions,
  rolePermissions: pgSchema.pgRolePermissions,
  users: pgSchema.pgUsers,
  sessions: pgSchema.pgSessions,
  siteSettings: pgSchema.pgSiteSettings,
  customPostTypes: pgSchema.pgCustomPostTypes,
  customFieldDefinitions: pgSchema.pgCustomFieldDefinitions,
  mediaAssets: pgSchema.pgMediaAssets,
  mediaFolders: pgSchema.pgMediaFolders,
  posts: pgSchema.pgPosts,
  postCustomFields: pgSchema.pgPostCustomFields,
  postRevisions: pgSchema.pgPostRevisions,
  plugins: pgSchema.pgPlugins,
  forms: pgSchema.pgForms,
  formSubmissions: pgSchema.pgFormSubmissions,
  taxonomies: pgSchema.pgTaxonomies,
  terms: pgSchema.pgTerms,
  postTerms: pgSchema.pgPostTerms,
  comments: pgSchema.pgComments,
  menus: pgSchema.pgMenus,
  applicationPasswords: pgSchema.pgApplicationPasswords,
  passkeys: pgSchema.pgPasskeys,
  wpIdSequences: pgSchema.pgWpIdSequences,
  backgroundJobs: pgSchema.pgBackgroundJobs,
  webhooks: pgSchema.pgWebhooks,
  webhookDeliveries: pgSchema.pgWebhookDeliveries,
  passwordResetTokens: pgSchema.pgPasswordResetTokens,
  userTotp: pgSchema.pgUserTotp,
  auditLog: pgSchema.pgAuditLog,
  keptFolders: pgSchema.pgKeptFolders,
  licences: pgSchema.pgLicences,
  redirects: pgSchema.pgRedirects,
  notFoundLog: pgSchema.pgNotFoundLog,
  idempotencyKeys: pgSchema.pgIdempotencyKeys,
  pluginMigrations: pgSchema.pgPluginMigrations,
  sharedState: pgSchema.pgSharedState,
  notifications: pgSchema.pgNotifications,
  notificationPreferences: pgSchema.pgNotificationPreferences,
  pluginHealth: pgSchema.pgPluginHealth,
  mediaUsage: pgSchema.pgMediaUsage,
  modelSnapshots: pgSchema.pgModelSnapshots,
} as unknown as typeof schema;

const MYSQL_SCHEMA_MAP = {
  roles: mysqlSchema.myRoles,
  permissions: mysqlSchema.myPermissions,
  rolePermissions: mysqlSchema.myRolePermissions,
  users: mysqlSchema.myUsers,
  sessions: mysqlSchema.mySessions,
  siteSettings: mysqlSchema.mySiteSettings,
  customPostTypes: mysqlSchema.myCustomPostTypes,
  customFieldDefinitions: mysqlSchema.myCustomFieldDefinitions,
  mediaAssets: mysqlSchema.myMediaAssets,
  mediaFolders: mysqlSchema.myMediaFolders,
  posts: mysqlSchema.myPosts,
  postCustomFields: mysqlSchema.myPostCustomFields,
  postRevisions: mysqlSchema.myPostRevisions,
  plugins: mysqlSchema.myPlugins,
  forms: mysqlSchema.myForms,
  formSubmissions: mysqlSchema.myFormSubmissions,
  taxonomies: mysqlSchema.myTaxonomies,
  terms: mysqlSchema.myTerms,
  postTerms: mysqlSchema.myPostTerms,
  comments: mysqlSchema.myComments,
  menus: mysqlSchema.myMenus,
  applicationPasswords: mysqlSchema.myApplicationPasswords,
  passkeys: mysqlSchema.myPasskeys,
  wpIdSequences: mysqlSchema.myWpIdSequences,
  backgroundJobs: mysqlSchema.myBackgroundJobs,
  webhooks: mysqlSchema.myWebhooks,
  webhookDeliveries: mysqlSchema.myWebhookDeliveries,
  passwordResetTokens: mysqlSchema.myPasswordResetTokens,
  userTotp: mysqlSchema.myUserTotp,
  auditLog: mysqlSchema.myAuditLog,
  keptFolders: mysqlSchema.myKeptFolders,
  licences: mysqlSchema.myLicences,
  redirects: mysqlSchema.myRedirects,
  notFoundLog: mysqlSchema.myNotFoundLog,
  idempotencyKeys: mysqlSchema.myIdempotencyKeys,
  pluginMigrations: mysqlSchema.myPluginMigrations,
  sharedState: mysqlSchema.mySharedState,
  notifications: mysqlSchema.myNotifications,
  notificationPreferences: mysqlSchema.myNotificationPreferences,
  pluginHealth: mysqlSchema.myPluginHealth,
  mediaUsage: mysqlSchema.myMediaUsage,
  modelSnapshots: mysqlSchema.myModelSnapshots,
} as unknown as typeof schema;

/** Table keys in foreign-key order (parents first), for copying between databases. */
export const TABLE_KEYS = Object.keys(PG_SCHEMA_MAP) as Array<keyof typeof schema>;

/** Which engine a Drizzle db (or transaction) talks to; without one, the configured engine. */
export function dialectOf(db?: unknown): DatabaseDialect {
  if (!db) return detectDatabaseDialect();
  if (typeof (db as { run?: unknown }).run === 'function') return 'sqlite'; // better-sqlite3
  return is((db as { dialect?: unknown }).dialect, MySqlDialect) ? 'mysql' : 'postgres';
}

const SCHEMAS: Record<DatabaseDialect, typeof schema> = {
  sqlite: schema,
  postgres: PG_SCHEMA_MAP,
  mysql: MYSQL_SCHEMA_MAP,
};

/** Returns the dialect-matching Drizzle table definitions for SQLite, PostgreSQL or MySQL. */
export function schemaFor(db?: unknown): typeof schema {
  return SCHEMAS[dialectOf(db)];
}
