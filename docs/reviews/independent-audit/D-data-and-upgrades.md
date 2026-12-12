# Area D: Data & Upgrades

## 1. Schema Design & Constraints

- **Core Schema (`packages/core/src/server/db/schema.ts`, `pg-schema.ts`, `mysql-schema.ts`):**
  - Core tables use UUID `text` primary keys, `CURRENT_TIMESTAMP` ISO-8601 text timestamps (on SQLite), and explicit foreign keys (`onDelete: 'cascade' | 'restrict' | 'set null'`).
  - **Redundant & Missing Indexes (`CONFIRMED`):**
    - `users`: `email` has `.unique()` AND `index('idx_users_email')` (`schema.ts:55, 73`).
    - `custom_post_types`: `slug` has `.unique()` AND `index('idx_cpt_slug')` (`schema.ts:119, 136`).
    - `posts`: `uniqueIndex('uq_posts_type_slug')` AND `index('idx_posts_type_slug')` on the exact same `(postTypeSlug, slug)` columns (`schema.ts:231-232`). Meanwhile, the critical composite index `(status, is_sticky, published_at, created_at)` is missing, and `parentId` (`schema.ts:220`) has no FK and no index.
    - `post_custom_fields`: `primaryKey({ columns: [table.postId, table.fieldDefinitionId] })` AND `index('idx_pcf_post').on(table.postId)` (`schema.ts:253-254`).
  - **Unencrypted sensitive columns (`CONFIRMED`):** `user_totp.secret` is stored in plaintext (`totp-service.ts:104`).
  - **Schema Drift Risk (`LIKELY`):** Core schemas are duplicated manually across three files (`schema.ts`, `pg-schema.ts`, `mysql-schema.ts`) and three immutable migration folders (`migrations/`, `pg-migrations/`, `mysql-migrations/`). Keeping all three in exact parity over time is error-prone.

## 2. Transactions & Concurrency

- **SQLite (`db/async-adapter.ts:21-132`):**
  - `execTransaction` serializes SQLite transactions using a global promise chain (`sqliteTxTail`) and `AsyncLocalStorage` (`txContext`).
  - **Weakness (`LIKELY`):** As noted in `async-adapter.ts:18`, any raw `better-sqlite3` `.prepare().get()/.all()/.run()` call that forgets `waitForForeignSqliteTx()` can execute inside another request's open `BEGIN ... COMMIT` transaction and be rolled back if that transaction fails.
  - **Throughput bottleneck (`CONFIRMED`):** Serializing all write transactions globally on a single connection limits write concurrency on SQLite.
- **PostgreSQL & MySQL (`model-service.ts:120-148`, `db/migrate.ts:50-58`):**
  - MySQL does not support transactional DDL (`migrate.ts:51-53`), so a failed migration or Model Builder schema change on MySQL can leave partial DDL applied.

## 3. Migrations, Backup, Restore & Upgrades

- **Immutable migrations:** Hash-locked migrations run automatically on `mayo start` via `runDialectMigrations(connection)` (`server.ts:50`).
- **Site migrations (`cli.ts:126-130`, `developer-guide.md:133`):** `mayo make:migration <name>` generates raw `.sql` files in `<siteDir>/migrations/`. However, the developer must write SQL that works on whichever engine they use (no dialect-specific SQL folders for site migrations), and `db:switch` explicitly **does not copy** user-created tables from `migrations/` (`developer-guide.md:148`).
- **Backup & Restore (`backup-service.ts`, `logical-backup.ts`):**
  - SQLite uses `sqlite.backup()` + `PRAGMA integrity_check` + table check; restore takes a safety backup before swapping files.
  - PostgreSQL and MySQL use `logical-backup.ts` (`*.json.gz` with SHA-256 manifest, row-count verification, and transactional restore on SQLite/PG).
  - **Scalability limit (`LIKELY`):** `createLogicalBackup` (`logical-backup.ts:118-127`) loads **every row of every table into memory** and runs `JSON.stringify(data)` + `gzipAsync` on the whole string. On a site with 100k–1M posts, logical backup/restore will OOM or exceed memory limits.
- **Data loss risks (`LIKELY`):**
  - `db:switch` skips user `migrations/` tables and `uploads/`.
  - `backup-service.ts` only backs up the database, not `uploads/`, `themes/`, `plugins/`, or `.env` (including `MAYO_SECRET_KEY`—losing `MAYO_SECRET_KEY` makes stored encrypted AI keys unreadable).
  - Pre-release upgrades: `README.md:14` explicitly warns that schema and formats can still change; no automated upgrade test from an older release tag was found.
