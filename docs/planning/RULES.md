> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../AGENTS.md), [docs/TASKS.md](../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Mayo Engineering Rules & Standards (RULES.md)

**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  
**Enforcement Level**: STRICT & MANDATORY  

This document defines the absolute, non-negotiable engineering rules for the Mayo codebase. Every developer, automated script, and AI agent must adhere to these rules without exception.

---

### Rule 0 — Documentation First
Before any line of code is created or modified, the reading checklist defined in [README.md](README.md) must be satisfied. Implementation must trace directly to an approved task in [implementation/phases.md](implementation/phases.md) and a requirement in [requirements/functional-requirements.md](requirements/functional-requirements.md).

### Rule 1 — Technology Stack Integrity
The approved platform stack is:
* **Node.js**: `>= 20.18.0 LTS`
* **TypeScript**: Strict mode enabled (`"strict": true` in `tsconfig.json`)
* **Express.js**: `4.21+` or `5.x`
* **Astro**: `4.16+` or `5.x` via `@astrojs/node`
* **Database**: SQLite via `better-sqlite3` (`11.5+`) default, abstracted through `drizzle-orm`
* **UI**: React (`18.3+`) with Tailwind CSS (`3.4+`) and TipTap (`2.9+`)
No unapproved framework or language may be introduced. Absolutely no PHP, Python, or Ruby dependencies.

### Rule 2 — Data Contracts & API Standards
* All REST endpoints must reside under `/api/v1/`.
* All JSON payloads and responses must use `camelCase` for properties and `snake_case` for database column mappings.
* All date/time fields must be serialized in ISO 8601 UTC format (`YYYY-MM-DDTHH:mm:ss.sssZ`).
* All success responses must use the canonical response envelope:
  ```json
  {
    "success": true,
    "data": { ... },
    "meta": { "timestamp": "...", "version": "1.0.0" }
  }
  ```
* All error responses must use the canonical error schema defined in [knowledge/error-handling.md](knowledge/error-handling.md).

### Rule 3 — Naming Conventions
* **Directories & Files**: `kebab-case` (e.g., `visual-installer.ts`, `auth-middleware.ts`, `product-card.astro`).
* **Classes & TypeScript Types/Interfaces**: `PascalCase` (e.g., `PostRepository`, `PluginManifest`).
* **Functions & Variables**: `camelCase` (e.g., `getPostBySlug`, `currentUserSession`).
* **Constants & Environment Variables**: `UPPER_SNAKE_CASE` (e.g., `SESSION_SECRET`, `DEFAULT_PAGE_SIZE`).
* **Database Tables & Columns**: `snake_case` plural for tables (`posts`, `custom_field_values`) and singular for columns (`created_at`, `user_id`).

### Rule 4 — Security by Design
* All untrusted inputs must be validated using **Zod** schemas before processing.
* Passwords must be hashed using **Argon2id** (or bcrypt with salt rounds >= 12).
* Session cookies must be marked `HttpOnly`, `SameSite=Lax` (or `Strict`), and `Secure` in production.
* All rich-text inputs rendered on public pages must be sanitized with **Mayo allowlist sanitiser** to eliminate XSS risks.
* File uploads must validate MIME-types via magic numbers (not just file extensions) and store files with randomized UUID filenames outside the web-accessible executable path.
* Path traversal protections must be enforced on all dynamic file operations.

### Rule 5 — AI Agent Logging Discipline
Every AI session must:
1. Update [AGENT-LOG.md](AGENT-LOG.md) to `In Progress` with the Agent/Model name and starting timestamp.
2. Record files modified, tests run, and verification evidence.
3. Update status to `Completed` or `Needs Review` upon task conclusion.
4. Never fabricate task entries or claim completion without verified test runs.

### Rule 6 — Testing & Verification
* Every functional requirement must have matching unit or integration tests.
* Implementation of endpoints requires API contract integration tests using Supertest or Vitest.
* Astro components must be verified for correct HTML rendering and zero client-side JavaScript leakage.
* Visual setup wizard flows must have automated E2E tests covering the complete first-install path.

### Rule 7 — Documentation Synchronization
Whenever code, schema, API contracts, or configuration options change:
* The corresponding files in `architecture/`, `requirements/`, `modules/`, and `knowledge/` must be updated within the same pull request or commit.
* [CHANGELOG.md](CHANGELOG.md) must be updated with the version increment and changes.

### Rule 8 — Project Directory Structure
All application source code must be organized strictly according to the approved directory layout:
```
astro/
├── src/
│   ├── server/             # Express.js backend core
│   │   ├── api/            # Route controllers & routers
│   │   ├── middleware/     # Auth, session, error handlers
│   │   ├── services/       # Business logic
│   │   └── db/             # Drizzle schemas, migrations & connection
│   ├── admin/              # White-label React admin dashboard
│   ├── client/             # Astro frontend theme components & layouts
│   └── plugins/            # Core and modular plugins
```

### Rule 9 — Standardized Error Handling
* Never let raw uncaught exceptions bubble up to the client or leak database stack traces.
* Map errors to standardized stable error codes (e.g., `AUTH_INVALID_CREDENTIALS`, `POST_NOT_FOUND`).
* Always log internal stack traces with request correlation IDs via the structured logger.

### Rule 10 — Phase Discipline
* Tasks must be executed in order of their dependency prerequisites.
* Do not proceed to Phase 2 (Admin UI) until Phase 1 (Foundation & Installer) has passed all completion criteria.
* Never mark a task completed until its acceptance criteria are empirically satisfied.

### Rule 11 — Scope Control & Anti-Bloat
* No premature microservices, message brokers (Kafka/RabbitMQ), or multiple database instances.
* Keep the installation zero-config by default.
* No unauthorized third-party libraries or unvetted dependencies.

### Rule 12 — Code Quality & Linting
* Code must pass `eslint` with zero warnings or errors.
* Code must pass `prettier` formatting.
* Strict TypeScript compilation (`tsc --noEmit`) must report zero type errors.

### Rule 13 — Git Discipline & Workspace Safety
* Do not perform destructive git operations (`reset --hard`, `clean -fd`, `push --force`) without explicit user permission.
* Always inspect git status before beginning any file modifications.
* Write atomic, descriptive commit messages following the Conventional Commits specification (`feat:`, `fix:`, `docs:`, `test:`).

### Rule 14 — Evidence-Based Completion
* "It should work" or "looks good" is not acceptable.
* Every claimed fix or feature must provide demonstrable evidence: passing test runner output, curl response, or screenshot/DOM snapshot.
