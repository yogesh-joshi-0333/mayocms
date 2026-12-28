> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Mayo CMS — v1.x Feature Implementation Plan

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

This document outlines the phased implementation plan for the 9 post-v0.1.0 platform features. Each feature is implemented on a feature branch with unit and integration tests, verified with `npm run build`, `npm run typecheck`, `npm test`, and `npm run test:coverage`, and committed before moving to the next feature.

## Implementation Order (Dependency & Risk-Ordered)

### Phase A — Core Operations & Integrations (Zero External Infra)
1. **Automated Database Backup & Restoration**
   - **Scope:** SQLite online backup via `better-sqlite3` `db.backup()`, backup manifest & retention pruning, restore with safety pre-backup, REST API (`/api/v1/tools/backups`), CLI commands (`backup:create`, `backup:list`, `backup:restore`), scheduled backup timer, and Admin UI in `ToolsView.tsx`.
   - **Tests:** Backup creation, integrity verification, retention pruning, restore round-trip, RBAC (`settings:manage`), and path-traversal protection.

2. **Background Job Infrastructure (Image Processing & Scheduled Tasks)**
   - **Scope:** SQLite-backed `jobs` table (new immutable Drizzle migration), job enqueue/claim/retry/dead-letter engine, worker loop replacing raw `setInterval` in `scheduler.ts`, and async Sharp image variant generation.
   - **Tests:** Enqueue, concurrent claim safety, exponential retry, dead-letter handling, and scheduled task execution.

3. **Webhooks & Event-Driven Integrations**
   - **Scope:** `webhooks` and `webhook_deliveries` tables, HMAC-SHA256 payload signing (`X-Mayo-Signature-256`), SSRF-safe URL validation (reusing `plugin-http.ts` guards), CRUD & delivery log API (`/api/v1/webhooks`), and hooks bridge (`save_post`, `transition_post_status`, `deleted_post`, `wp_login`, `user_register`, etc.).
   - **Tests:** Signature verification, SSRF blocking, delivery retries via job queue, and RBAC.

### Phase B — Content, Migration & Storage
4. **Gutenberg / WXR Migration Compatibility Improvements**
   - **Scope:** Expand `wxr-importer.ts` to parse Gutenberg block comments (`<!-- wp:paragraph -->`, `wp:heading`, `wp:image`, `wp:quote`, `wp:list`, `wp:code`, `wp:separator`) into structured TipTap JSON nodes, preserve media references, and report detailed import summaries.
   - **Tests:** Gutenberg block-to-TipTap conversion unit tests + WXR end-to-end import tests.

5. **Advanced Custom-Field Types & Relationships**
   - **Scope:** Extend `field-validator.ts` and `SchemaBuilderView.tsx` / `PostEditorView.tsx` with `select`, `multiselect`, `relation` (post-to-post), `media` (asset ID reference), and `repeater` field types, plus hydrated relational responses in `/api/v1/content/:postType`.
   - **Tests:** Validation, circular-reference guards, and relational hydration tests.

6. **Object Storage Support (S3-Compatible)**
   - **Scope:** Storage provider abstraction (`StorageProvider` interface with `LocalStorageProvider` and `S3StorageProvider` using AWS SigV4 or `@aws-sdk/client-s3` with owner approval), `STORAGE_PROVIDER` / `S3_*` env config, and signed/proxied media URLs.
   - **Tests:** Provider unit tests with mocked S3 HTTP endpoint + local fallback tests.

### Phase C — Ecosystem, Localization & Scale
7. **Plugin Marketplace & Update Mechanism**
   - **Scope:** Remote catalog client (`mayo.devyogesh.com` / configurable registry URL), installed vs. available version comparison, one-click ZIP download + staged atomic update (reusing `zip-utils.ts` + fresh admin permission consent), and UI in `PluginsView.tsx` / `ThemesView.tsx`.
   - **Tests:** Mock registry catalog, update check, and permission-diff consent enforcement.

8. **Multilingual Content Management**
   - **Scope:** `locale` & `translation_group_id` columns on `posts`, site language settings, localized public routing (`/:locale/...`), `<link rel="alternate" hreflang="...">` SEO tags, and translation switcher in `PostEditorView.tsx`.
   - **Tests:** Multi-locale routing, fallback behavior, and translation linking.

9. **PostgreSQL Adapter for Larger Installations**
   - **Scope:** Dialect abstraction layer (`db/client.ts`), PostgreSQL schema & migrations (with owner approval for `pg` dependency), `tsvector` full-text search parity with SQLite FTS5, and shared rate-limit/session/scheduler locking.
   - **Tests:** Dialect unit tests + PostgreSQL integration suite (when `DATABASE_URL` is configured).
