# Area H: Reliability & Operations

## 1. Startup, Health Checks & Graceful Shutdown

- **Startup (`server.ts:26-107`):**
  - Validates `.env` and `mayo.config.*` with Zod (`loadEnvConfig`), runs `runDialectMigrations`, initializes `createApp`, starts 4 background timers (`postScheduler`, `backupScheduler`, `jobWorker`, `sessionCleanup`), and binds HTTP with interactive port prompt (`listenWithPortPrompt`).
- **Health check (`routes/api.ts:41-49`):**
  - `GET /api/v1/health` checks DB connectivity and reports version + job counts, returning `200` or `503`.
  - **Gap (`LIKELY`):** Does not check disk space, S3 reachability, or whether active plugins' child processes are healthy.
- **Graceful shutdown (`server.ts:69-88`):**
  - Stops the 4 background timers and calls `server.close()` with a 10s force-exit timeout.
  - **Bug (`CONFIRMED`):** `shutdown()` **never calls `closeDatabase()`** and **never terminates active plugin child processes** (`deactivatePluginRuntime`). On `SIGTERM`/`SIGINT`, SQLite WAL checkpointing on close is skipped and plugin child processes may be orphaned or killed abruptly.

## 2. Logging, Monitoring & Configuration

- **Logging (`logger.ts`, `app.ts:84`):** Structured JSON logging via `pino` + `pino-http` (pretty-printed in dev).
  - **Gap (`LIKELY`):** No `X-Request-Id` correlation header propagation or OpenTelemetry/Prometheus `/metrics` endpoint.
- **Configuration (`config/env.ts`, `config/site-config.ts`):** Clean Zod validation with helpful startup error formatting (`startup-errors.ts`).

## 3. Running 2+ Instances (`MAYO_SHARED_STATE=db`)

Mayo added opt-in `MAYO_SHARED_STATE=db` (`services/shared/shared-state.ts`) for rate limits, passkey challenges, 2FA tickets, singleton lease (scheduler/backups/cleanup), and route-cache version invalidation. However, **multi-instance operation still breaks in several ways (`CONFIRMED`):**
1. **Plugin state is per-process:** Activating, deactivating, or updating a plugin on Instance A does **not** start/stop/reload that plugin's child process on Instance B.
2. **Theme builds & `astro-ssr` themes are local to disk:** `astro-theme-builder.ts:42` uses an in-memory `let buildRunning = false` lock, and built themes live in `<siteDir>/.mayo/theme-builds/`. Without shared filesystem storage, Instance B won't have the build.
3. **Cache invalidation storm:** `route-cache.ts:46-55, 88-96` uses a single global `route-cache` version counter; any post edit clears the **entire** 200-entry LRU on all instances within 2s.
4. **Local uploads:** Default `uploads/` storage is local disk; multi-instance requires S3 (`STORAGE_PROVIDER=s3`).

## 4. Deployment & Cross-Platform Installers

- **Deployment:** **No `Dockerfile`, `docker-compose.yml`, or production process-manager/reverse-proxy guide** exists.
- **Installers (`docs/site/homepage/install.sh`, `install.ps1`, `packages/create-mayo`):**
  - `install.sh` / `install.ps1` automate cloning + downloading Node 26 with checksum verification.
  - `packages/create-mayo` scaffolds a site folder, but `mayocms` is not published to npm yet.
- **Windows vs macOS/Linux (`CONFIRMED`):**
  - Core path handling consistently uses `node:path` (`join`, `resolve`, `sep`), and `run-vitest.mjs` handles Windows drive-letter casing (`realpathSync.native`).
  - However, CLI cold-start and Vitest suite performance on Windows are severely degraded (33-minute `npm test`, 15–18s per CLI command, `site-dir.test.ts` cold-boot timeout).
