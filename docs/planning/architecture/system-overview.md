> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# System Architecture Overview (system-overview.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document describes the high-level system architecture, operational layers, trust boundaries, and request lifecycles of Mayo.

---

## 1. High-Level System Architecture Diagram

```
+===================================================================================================+
|                                    CLIENT BROWSER / CONSUMER                                      |
+===================================================================================================+
          |                                 |                                  |
          | Public Page Requests            | Admin UI & API Calls             | Setup Wizard
          v                                 v                                  v
+===================================================================================================+
|                                       NODE.JS PROCESS BOUNDARY                                    |
|                                                                                                   |
|  +---------------------------------------------------------------------------------------------+  |
|  |                                  Express.js HTTP Server                                     |  |
|  |                                                                                             |  |
|  |  +---------------------------------------------------------------------------------------+  |  |
|  |  |                          Global Middleware Pipeline                                   |  |  |
|  |  |  * Helmet (Security Headers)  * Rate Limiter  * CORS / CSRF Guard  * Structured Logger|  |  |
|  |  +-------------------------------------------+-------------------------------------------+  |  |
|  |                                              |                                                 |  |
|  |        +-------------------------------------+-----------------------------------+             |  |
|  |        |                                     |                                   |             |  |
|  |        v                                     v                                   v             |  |
|  |  +----------------------+          +----------------------+          +----------------------+  |  |
|  |  | Visual Setup Router  |          |   Core REST API      |          | Admin Static Assets  |  |  |
|  |  |      (/setup/*)      |          |    (/api/v1/*)       |          |      (/admin/*)      |  |  |
|  |  +----------------------+          +----------------------+          +----------------------+  |  |
|  |  | * System Checks      |          | * /auth (Login/RBAC) |          | * React Admin SPA    |  |  |
|  |  | * DB Migration Run   |          | * /content (CPT CRUD)|          | * TipTap Block Editor|  |  |
|  |  | * Super Admin Seed   |          | * /media (Uploads)   |          | * Schema Builder UI  |  |  |
|  |  | * Install Lock Write |          | * /plugins (Hooks)   |          | * Theme Customizer   |  |  |
|  |  +----------------------+          +----------------------+          +----------------------+  |  |
|  |                                              |                                                 |  |
|  |        +-------------------------------------+-----------------------------------+             |  |
|  |        | (Fall-through for unhandled routes)                                                   |  |
|  |        v                                                                                       |  |
|  |  +---------------------------------------------------------------------------------------+  |  |
|  |  |                             Astro SSR Middleware Handler                              |  |  |
|  |  |                                                                                       |  |  |
|  |  |  * Matches Route: "/" or "/<type>/:slug (e.g. /post/:slug; /<locale>/... for other languages)" or "/[...slug]"                                |  |  |
|  |  |  * Queries Database / Content Service for Page Post Tree                              |  |  |
|  |  |  * Evaluates Active Theme Layout (`src/client/themes/default/Layout.astro`)          |  |  |
|  |  |  * Maps TipTap JSON Blocks to Astro Zero-JS Components (<HeroBlock />, <GalleryBlock/>) |  |  |
|  |  |  * Injects Selective Client Islands (<SearchBar client:load />, <Cart client:visible>)|  |  |
|  |  |  * Streams Compiled Pure HTML & CSS back to Client Browser                             |  |  |
|  |  +---------------------------------------------------------------------------------------+  |  |
|  |                                              |                                                 |  |
|  +----------------------------------------------+-------------------------------------------------+  |
|                                                 | Queries & Transactions                             |
|                                                 v                                                    |
|  +---------------------------------------------------------------------------------------------+  |
|  |                              Data Access Layer (Drizzle ORM)                                |  |
|  |                                                                                             |  |
|  |  +-----------------------------------+             +-------------------------------------+  |  |
|  |  |   Default: SQLite (WAL Mode)      |             | Optional: External PostgreSQL/MySQL |  |  |
|  |  |   File: data/mayo.db       |             | Configured via Connection String    |  |  |
|  |  +-----------------------------------+             +-------------------------------------+  |  |
|  +---------------------------------------------------------------------------------------------+  |
|                                                 |                                                    |
|                                                 v                                                    |
|  +---------------------------------------------------------------------------------------------+  |
|  |                             Local File System / Storage Layer                               |  |
|  |                                                                                             |  |
|  |  * data/ (SQLite DB, Lockfiles, Backups)                                                    |  |
|  |  * uploads/ (Media assets, original images, WebP variants)                                  |  |
|  |  * plugins/ (Modular extensions & hook manifests)                                           |  |
|  +---------------------------------------------------------------------------------------------+  |
+===================================================================================================+
```

---

## 2. Component Responsibilities

1. **Express.js Core HTTP Engine**:
   * Manages the top-level network port (default: `4444`).
   * Evaluates security headers, rate limiting, and request correlation IDs.
   * Directs traffic to `/setup`, `/admin`, `/api/v1`, or yields to Astro.
2. **Visual Installer Engine**:
   * Inspects installation status on every boot.
   * Provides step-by-step API endpoints to test DB credentials, write configurations, and run migrations.
   * Writes the immutable lockfile upon completion.
3. **Core REST API (`/api/v1`)**:
   * Handles authenticated CRUD operations for users, roles, post types, posts, custom fields, and media.
   * Enforces Zod input validation and RBAC guards.
4. **Admin Dashboard (React SPA)**:
   * Client-side administrative dashboard served statically under `/admin`.
   * Integrates the TipTap visual block editor, media gallery selector, and schema builder.
5. **Astro SSR Engine**:
   * Operates as Express middleware via `@astrojs/node`.
   * Fetches published post data directly via internal service functions (bypassing HTTP overhead).
   * Generates lightning-fast, zero-JS HTML by default.
6. **Plugin Hook Bus**:
   * Implements synchronous and asynchronous event hooks (`hooks.on`) and value filters (`filters.apply`).
   * Dispatches system events (e.g., `beforePostSave`, `afterPostPublish`) to active plugins.

---

## 3. Trust Boundaries & Security Zones

```
[ UNTRUSTED PUBLIC ZONE ]
  Public Visitors, Form Submissions, API Consumers
        |
        v (TLS / HTTPS Termination)
[ PERIMETER SECURITY ZONE ]
  Helmet, Rate Limiting, CORS Guards, Request Size Limits (10MB)
        |
        v
[ AUTHENTICATION GATE ]
  Session Cookie Verification / RBAC Permission Check
        |
        +---> If Public Route: Astro SSR Renderer (Read-Only)
        |
        v (If /admin or /api/v1)
[ PRIVILEGED APPLICATION ZONE ]
  Express Controllers, Zod Validators, Hook Bus, Media Processing (Sharp)
        |
        v (Drizzle Parameterized Queries)
[ DATA PERSISTENCE ZONE ]
  SQLite File System (`data/`), Uploads Directory (`uploads/`)
```

---

## 4. Request Lifecycle: Public Page Visit

1. **Incoming Request**: Client browser requests `GET /post/getting-started`.
2. **Perimeter Filter**: Express runs global middleware (rate limiting, logging).
3. **Route Match Check**: Express verifies request is not `/setup`, `/admin`, or `/api/v1`.
4. **Yield to Astro**: Request passes into the `@astrojs/node` SSR middleware pipeline.
5. **Data Fetching**: Astro route `src/client/pages/[...slug].astro` executes its server-side frontmatter (`---`).
6. **Internal Query**: Frontmatter invokes `postService.getBySlug('getting-started')` directly against SQLite.
7. **Block Transformation**: The retrieved TipTap Block Tree is mapped to Astro components.
8. **HTML Stream**: Astro renders pure HTML/CSS and streams the response with `200 OK`.
9. **Client Rendering**: Browser renders the page in under 50ms with 0 KB client JavaScript.
