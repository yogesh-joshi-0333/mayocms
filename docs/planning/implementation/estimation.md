> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Implementation Effort & Complexity Estimation (estimation.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document provides task complexity ratings, effort estimates in engineering hours, role requirements, and technical risk profiles for each implementation phase.

---

## 1. Estimation Summary Table

| Phase ID & Name | Total Tasks | Total Engineering Hours | Dominant Roles Required | Risk Profile |
| :--- | :---: | :---: | :--- | :---: |
| **Phase 1: Foundation & Visual Installer** | 5 | 12 - 16 hrs | Backend Lead, Full-Stack Engineer | Low |
| **Phase 2: Auth, RBAC & Admin Dashboard** | 5 | 14 - 18 hrs | Security Engineer, React UI Lead | Medium |
| **Phase 3: Dynamic Schema & Custom Post Types** | 5 | 16 - 20 hrs | Database Architect, Backend Engineer | Medium |
| **Phase 4: Block Editor & Media Library** | 5 | 18 - 24 hrs | Frontend Lead, Full-Stack Engineer | Medium |
| **Phase 5: Astro Theme & Public Renderer** | 5 | 14 - 18 hrs | Astro Specialist, Frontend Designer | Low |
| **Phase 6: Plugin Architecture & Form Builder** | 5 | 16 - 22 hrs | Principal Architect, Full-Stack Engineer | High |
| **Total Project Scope** | **30 Tasks** | **90 - 118 hrs** | Multi-Disciplinary Engineering Team | Controlled |

---

## 2. Phase-by-Phase Task Breakdown

### Phase 1: Foundation & Visual Setup Wizard
* **TASK-101 (Server Scaffold)**: 2.5 hrs | Low Complexity | Express + Astro SSR adapter integration.
* **TASK-102 (SQLite & Drizzle Client)**: 2.0 hrs | Low Complexity | Connection pooling, WAL mode pragmas.
* **TASK-103 (Core Schema Migration)**: 2.5 hrs | Medium Complexity | Initial table structures and foreign keys.
* **TASK-104 (Setup REST API)**: 3.0 hrs | Medium Complexity | Health check, installer validation, lockfile writing.
* **TASK-105 (Setup Wizard UI)**: 4.0 hrs | Medium Complexity | 5-step React wizard with state validation.

### Phase 2: Auth, RBAC & White-Label Admin Dashboard
* **TASK-201 (AuthService & Argon2)**: 3.0 hrs | Medium Complexity | Cryptographic security and cookie serialization.
* **TASK-202 (RBAC Middleware)**: 2.5 hrs | Medium Complexity | Route permission guards.
* **TASK-203 (Admin SPA Layout)**: 4.5 hrs | Medium Complexity | Responsive Tailwind layout, sidebar, user navigation.
* **TASK-204 (White-Label Settings API)**: 3.0 hrs | Low Complexity | Logo, primary color, and site metadata endpoints.
* **TASK-205 (User Management CRUD)**: 3.5 hrs | Low Complexity | User table, role assignments, invitation modal.

### Phase 3: Dynamic Schema & Custom Post Types (ACF Engine)
* **TASK-301 (Post Type Schema)**: 2.5 hrs | Medium Complexity | Drizzle schema for post types and custom fields.
* **TASK-302 (SchemaService Logic)**: 3.5 hrs | Medium Complexity | Validation engine for dynamic field constraints.
* **TASK-303 (Schema Builder UI)**: 5.0 hrs | High Complexity | Visual drag-and-drop field builder in React.
* **TASK-304 (Dynamic Express Router)**: 4.0 hrs | High Complexity | Route generation for dynamic post type slugs.
* **TASK-305 (Admin Content Table)**: 3.0 hrs | Low Complexity | Generalized post listing with status filters.

### Phase 4: Block Editor & Media Library Pipeline
* **TASK-401 (TipTap Core Integration)**: 5.0 hrs | High Complexity | Custom blocks, slash commands, JSON serialization.
* **TASK-402 (Content Versioning Engine)**: 3.5 hrs | Medium Complexity | Revision snapshots and rollback logic.
* **TASK-403 (Sharp Image Worker)**: 3.5 hrs | Medium Complexity | WebP generation, aspect ratio preservation.
* **TASK-404 (Media API & Magic Bytes)**: 3.0 hrs | Medium Complexity | Secure upload endpoint with MIME verification.
* **TASK-405 (Media Library UI)**: 4.5 hrs | Medium Complexity | Grid selector, modal picker, ALT text manager.

### Phase 5: Astro Theme & Public SSR Renderer
* **TASK-501 (Astro Catch-All Router)**: 3.0 hrs | Medium Complexity | `/[...slug].astro` dynamic SSR query.
* **TASK-502 (Astro Native Blocks)**: 4.5 hrs | Medium Complexity | Block components matching TipTap JSON tree.
* **TASK-503 (Default Theme Layout)**: 3.5 hrs | Low Complexity | Clean responsive Astro layout.
* **TASK-504 (SEO & Metadata Engine)**: 2.5 hrs | Low Complexity | OpenGraph, Twitter, Schema.org tags.
* **TASK-505 (Route Caching Layer)**: 3.5 hrs | Medium Complexity | In-memory LRU cache with instant purge.

### Phase 6: Plugin Architecture & Form Builder Module
* **TASK-601 (Event Bus Engine)**: 4.0 hrs | High Complexity | Hook/filter priority queue and error isolation.
* **TASK-602 (Plugin Loader & Discovery)**: 3.5 hrs | Medium Complexity | File scanner, manifest validation, route mounting.
* **TASK-603 (Form Builder Backend)**: 3.5 hrs | Medium Complexity | Form schemas, submissions, email notifications.
* **TASK-604 (Form Builder UI)**: 4.5 hrs | High Complexity | Visual form constructor.
* **TASK-605 (FormBlock Component)**: 3.5 hrs | Medium Complexity | Astro interactive form island with Honeypot spam guard.
