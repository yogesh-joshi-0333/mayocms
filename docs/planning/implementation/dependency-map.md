> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Implementation Dependency Map (dependency-map.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document visualizes the prerequisite and blocking relationships between phases, modules, and tasks.

---

## 1. Phase-Level Dependency Graph

```
+-------------------------------------------------------------+
| Phase 1: Core Foundation & Visual Setup Wizard              |
| (TASK-101 to TASK-105)                                      |
+-------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Phase 2: Auth, RBAC & White-Label Admin Dashboard           |
| (TASK-201 to TASK-205)                                      |
+-------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Phase 3: Dynamic Schema & Custom Post Types (ACF Engine)    |
| (TASK-301 to TASK-305)                                      |
+-------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Phase 4: Block Editor (TipTap) & Media Library Pipeline     |
| (TASK-401 to TASK-405)                                      |
+-------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Phase 5: Astro Theme System & Public SSR Renderer           |
| (TASK-501 to TASK-505)                                      |
+-------------------------------------------------------------+
                               |
                               v
+-------------------------------------------------------------+
| Phase 6: Plugin Architecture & Form Builder Module          |
| (TASK-601 to TASK-605)                                      |
+-------------------------------------------------------------+
```

---

## 2. Task-Level Precedence Matrix

| Task ID | Task Name | Strict Prerequisites | Blocks |
| :--- | :--- | :--- | :--- |
| **TASK-101** | Unified Server Scaffold | Node.js 20+ Runtime | TASK-102, TASK-104 |
| **TASK-102** | SQLite & Drizzle Setup | TASK-101 | TASK-103 |
| **TASK-103** | Core Schema Migration | TASK-102 | TASK-104, TASK-201 |
| **TASK-104** | Setup REST API | TASK-101, TASK-103 | TASK-105 |
| **TASK-105** | Setup Wizard UI | TASK-104 | Phase 2 Initiation |
| **TASK-201** | AuthService & Argon2 | TASK-103, TASK-105 | TASK-202 |
| **TASK-202** | RBAC Middleware | TASK-201 | TASK-204, TASK-205 |
| **TASK-203** | Admin SPA Foundation | TASK-105 | TASK-204, TASK-205, TASK-303 |
| **TASK-204** | White-Label Settings | TASK-202, TASK-203 | TASK-503 |
| **TASK-205** | User Management CRUD | TASK-202, TASK-203 | Phase 3 Initiation |
| **TASK-301** | Post Type Drizzle Schema| TASK-205 | TASK-302 |
| **TASK-302** | SchemaService Engine | TASK-301 | TASK-303, TASK-304 |
| **TASK-303** | Schema Builder UI | TASK-302, TASK-203 | TASK-305 |
| **TASK-304** | Dynamic Express Router | TASK-302 | TASK-401, TASK-501 |
| **TASK-305** | Admin Content Table | TASK-303, TASK-304 | Phase 4 Initiation |
| **TASK-401** | TipTap Block Editor | TASK-305 | TASK-402, TASK-502 |
| **TASK-402** | Content Versioning | TASK-401 | TASK-501 |
| **TASK-403** | Sharp Media Worker | TASK-101 | TASK-404 |
| **TASK-404** | Media REST API | TASK-403, TASK-202 | TASK-405 |
| **TASK-405** | Media Library UI | TASK-404, TASK-401 | Phase 5 Initiation |
| **TASK-501** | Astro Catch-All Route | TASK-304, TASK-402 | TASK-502, TASK-503 |
| **TASK-502** | Astro Block Components | TASK-401, TASK-501 | TASK-503 |
| **TASK-503** | Default Theme Layout | TASK-204, TASK-502 | TASK-504 |
| **TASK-504** | SEO & Metadata Engine | TASK-503 | TASK-505 |
| **TASK-505** | Route Caching Layer | TASK-504 | Phase 6 Initiation |
| **TASK-601** | Plugin Hook Event Bus | TASK-505 | TASK-602 |
| **TASK-602** | Plugin Loader Engine | TASK-601 | TASK-603 |
| **TASK-603** | Form Builder Backend | TASK-602 | TASK-604 |
| **TASK-604** | Form Builder Admin UI | TASK-603 | TASK-605 |
| **TASK-605** | FormBlock Astro Island | TASK-604, TASK-502 | Full MVP Release |
