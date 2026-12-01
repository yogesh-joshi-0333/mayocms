> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](implementation/framework-master-plan.md). When they disagree, the master plan wins.

> **Note:** These are the original planning and architecture documents for Mayo, written before implementation. The code is the source of truth: later work changed some details, for example the sandboxed child-process plugin runner, plugin permissions, the WordPress-compatible `/wp-json/wp/v2` API, and the `mayocms` package layout. User documentation will live at https://mayo.devyogesh.com/docs.

# Mayo

**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  
**Current Status**: Planning & Architecture Complete (Ready for Implementation Phase 1)  

---

## 1. Project Overview

Mayo is an open-source, 100% white-label, modern web application and content platform built in pure JavaScript/TypeScript. It combines the visual simplicity, modularity, and plugin power of WordPress with the speed, developer ergonomics, and security of Express.js and Astro.

### Core Value Proposition
* **Zero PHP, Pure JavaScript**: A unified Node.js runtime across both backend services and frontend presentation.
* **1-Time Visual Setup Wizard (`/setup`)**: Seamless 5-minute visual installation with zero manual database or environment file editing.
* **100% White-Label**: Fully customizable dashboard branding, logos, accent colors, and unbranded client experiences.
* **Unmatched Performance**: Built-in Astro SSR and Islands architecture delivering 95–100 Google Lighthouse scores out of the box with zero JavaScript shipped by default for static content.
* **Zero Database Configuration Required**: Out-of-the-box local SQLite database engine (`better-sqlite3`). *(Note: v0.1.0 is SQLite-only; a PostgreSQL adapter is planned for future larger-scale deployments.)*
* **Extensible Plugin & Hook System**: WordPress-equivalent action and filter architecture (`hooks.on()`, `filters.apply()`) enabling modular forms, e-commerce, memberships, booking, and custom schemas.

---

## 2. Architecture at a Glance

The platform runs as a **single unified Node.js process** orchestrating the Express backend, internal APIs, SQLite persistence, and Astro SSR middleware:

```
+-----------------------------------------------------------------------------------+
|                            Unified Node.js Runtime                                |
|                                                                                   |
|  +-----------------------------------------------------------------------------+  |
|  |                            Express.js HTTP Server                            |  |
|  |                                                                             |  |
|  |  +--------------------+  +--------------------+  +-----------------------+  |  |
|  |  |  Visual Installer  |  |  Admin Dashboard   |  |   Core REST API       |  |  |
|  |  |     (/setup/*)     |  |     (/admin/*)     |  |     (/api/v1/*)       |  |  |
|  |  +--------------------+  +--------------------+  +-----------------------+  |  |
|  |  +--------------------+  +--------------------+  +-----------------------+  |  |
|  |  |   Plugin Engine    |  |  Auth & Sessions   |  | Media & Asset Handler |  |  |
|  |  | (Lifecycle Hooks)  |  |      (RBAC)        |  |  (WebP/AVIF Pipeline) |  |  |
|  |  +--------------------+  +--------------------+  +-----------------------+  |  |
|  +---------------------------------------+-------------------------------------+  |
|                                          | Fallback to SSR                        |
|                                          v                                        |
|  +-----------------------------------------------------------------------------+  |
|  |                       Astro SSR Rendering Middleware                        |  |
|  |                                                                             |  |
|  |  * Public Routes: "/", "/[...slug]", "/<type>/* (e.g. /post/*; /<locale>/... for other languages)"                               |  |
|  |  * Dynamic Theme Layouts & Template Routing                                 |  |
|  |  * Zero-JS HTML rendering + Hydrated Client Islands (<Island client:visible>) |
|  +-----------------------------------------------------------------------------+  |
|                                          |                                        |
|                                          v                                        |
|  +-----------------------------------------------------------------------------+  |
|  |                     Data Access Layer (Drizzle ORM)                         |  |
|  |         Default: SQLite (WAL mode) | Optional: PostgreSQL / MySQL           |  |
|  +-----------------------------------------------------------------------------+  |
+-----------------------------------------------------------------------------------+
```

---

## 3. Technology Stack

| Layer | Primary Technology | Version | Purpose |
| :--- | :--- | :--- | :--- |
| **Runtime** | Node.js LTS | `>= 20.18.0` | Server runtime environment |
| **Language** | TypeScript / JavaScript | `5.6+` | Type-safe implementation across frontend and backend |
| **Backend Framework** | Express.js | `4.21+` / `5.0` | API routing, middleware pipeline, authentication, uploads |
| **Frontend Framework** | Astro | `4.16+` / `5.0` | SSR rendering engine, theme components, Islands architecture |
| **Astro Node Adapter** | `@astrojs/node` | Latest | Middleware mode binding Astro directly into Express |
| **Database Engine** | SQLite via `better-sqlite3` | `11.5+` | High-performance zero-configuration default storage |
| **Data Access / ORM** | Drizzle ORM | `0.36+` | Type-safe migrations, queries, and multi-dialect support |
| **Admin Dashboard UI** | React + Tailwind CSS | `18.3+` / `3.4+` | Snappy, responsive administrative interface |
| **Block Editor** | TipTap Core & Extensions | `2.9+` | Modern Notion/Gutenberg-style headless block editor |
| **Image Processing** | Sharp | `0.33+` | Automated image compression, resizing, WebP/AVIF generation |

---

## 4. Mandatory AI Agent Reading Checklist

Any AI agent interacting with this project MUST complete this checklist in strict order prior to modifying code or planning tasks:

```
[ ] Step 1: Read RULES.md (Enforceable engineering rules & quality constraints)
[ ] Step 2: Read AGENT-LOG.md (Current active phase, task history, and handover status)
[ ] Step 3: Read knowledge/setup/current-project-state.md (Repository baseline & state)
[ ] Step 4: Read requirements/PRD.md (Product vision, business goals, and non-goals)
[ ] Step 5: Read requirements/functional-requirements.md (Traceable requirements specifications)
[ ] Step 6: Read architecture/system-overview.md and architecture/api-design.md
[ ] Step 7: Read implementation/phases.md (Authoritative phase and task list)
[ ] Step 8: Read the specific module documentation in modules/ related to the current task
```

### Action Protocol Post-Checklist
1. Announce current Phase and Task ID.
2. Confirm zero regressions against [RULES.md](file://docs/planning/RULES.md).
3. Mark task `In Progress` in [AGENT-LOG.md](file://docs/planning/AGENT-LOG.md).
4. Implement incrementally with unit/integration tests.
5. Record verification evidence before marking `Completed`.

---

## 5. Documentation Navigation & Sitemap

```
mayo/
├── README.md                                  <- (You are here)
├── RULES.md                                   <- Engineering rulebook & quality gates
├── AGENT-LOG.md                               <- AI agent activity log & session handover
├── PROMPT.md                                  <- Reusable prompts for agents & development
├── CHANGELOG.md                               <- Project version history & release changes
├── GLOSSARY.md                                <- Canonical project domain terminology
│
├── requirements/
│   ├── PRD.md                                 <- Product requirements document
│   ├── functional-requirements.md             <- Functional requirements with unique IDs
│   ├── non-functional-requirements.md         <- Scalability, security & performance specs
│   ├── acceptance-criteria.md                 <- Observable Given/When/Then acceptance tests
│   ├── constraints.md                         <- Hardware, platform & licensing constraints
│   └── open-questions.md                      <- Unresolved questions & impact register
│
├── architecture/
│   ├── system-overview.md                     <- Detailed architecture & trust boundaries
│   ├── component-design.md                    <- Component responsibilities & interfaces
│   ├── data-flow.md                           <- Sequence diagrams for major operations
│   ├── database-design.md                     <- Entity relationships, tables & schema specs
│   ├── api-design.md                          <- REST API contracts, endpoints & examples
│   ├── integration-design.md                  <- Email, storage & third-party service contracts
│   ├── deployment-architecture.md             <- Single-server, Docker & VPS topology
│   └── scalability-and-performance.md         <- Caching, concurrency & query optimization
│
├── implementation/
│   ├── phases.md                              <- Authoritative phased task list
│   ├── estimation.md                          <- Effort & complexity estimations
│   ├── dependency-map.md                      <- Prerequisite mapping across tasks & modules
│   ├── implementation-status.md               <- Real-time implementation progress tracker
│   └── release-plan.md                        <- Milestones, versioning & rollback protocol
│
├── knowledge/
│   ├── coding-standards.md                    <- TypeScript, linting & code structure rules
│   ├── error-handling.md                      <- Standard error codes & envelope schema
│   ├── security-standards.md                  <- OWASP, RBAC, CSRF & upload hardening
│   ├── testing-guide.md                       <- Unit, integration & E2E testing guide
│   ├── performance-guide.md                   <- Core Web Vitals, caching & memory tuning
│   ├── observability.md                       <- Structured logging & health monitoring
│   ├── troubleshooting.md                     <- Known failure scenarios & resolution runbooks
│   ├── compatibility.md                       <- Browser & Node.js compatibility matrices
│   │
│   └── setup/
│       ├── current-project-state.md           <- Baseline code state & installed files
│       ├── install-guide.md                   <- Step-by-step installation instructions
│       ├── environment-configuration.md       <- Environment variables & default settings
│       └── development-workflow.md            <- Local development & testing workflow
│
├── modules/
│   ├── core-server.md                         <- Express + Astro runtime orchestrator
│   ├── visual-installer.md                    <- 5-minute visual setup wizard
│   ├── auth-and-rbac.md                       <- User authentication & role management
│   ├── schema-and-post-types.md               <- Dynamic post types & custom fields (ACF)
│   ├── content-and-block-editor.md            <- TipTap visual block editor integration
│   ├── media-library.md                       <- File upload & automated image optimization
│   ├── theme-and-astro-renderer.md            <- Astro frontend theme delivery engine
│   ├── plugin-engine.md                       <- Hook/filter lifecycle & plugin loader
│   └── form-builder.md                        <- Visual form builder & data collection
│
├── workflows/
│   ├── super-admin.md                         <- Super Admin operational lifecycle
│   ├── content-editor.md                      <- Content publishing & editing lifecycle
│   ├── site-visitor-member.md                 <- Visitor browsing & member authentication
│   └── plugin-developer.md                    <- Third-party plugin development workflow
│
├── decisions/
│   ├── ADR.md                                 <- Architecture decision records index
│   └── records/
│       ├── ADR-001-hybrid-express-astro-runtime.md
│       ├── ADR-002-sqlite-default-storage-with-drizzle.md
│       ├── ADR-003-tiptap-block-content-schema.md
│       ├── ADR-004-hook-based-plugin-architecture.md
│       └── ADR-005-white-label-theming-strategy.md
│
├── testing/
│   ├── test-strategy.md                       <- QA philosophy & testing pyramid
│   ├── test-cases.md                          <- Test scenarios mapped to requirements
│   └── regression-strategy.md                 <- Automated CI regression protection
│
└── operations/
    ├── deployment-guide.md                    <- VPS, PM2, systemd & Docker deployment
    ├── monitoring.md                          <- Health check probes & log inspection
    ├── backup-and-recovery.md                 <- SQLite hot backup & restore procedures
    └── maintenance.md                         <- Updates, migration & vacuum procedures
```

---

## 6. Implementation Status

| Milestone | Target Phase | Status | Target Completion |
| :--- | :--- | :---: | :---: |
| **Phase 0: Documentation & Architecture** | Architecture | **Completed** | 2026-11-25 |
| **Phase 1: Foundation & Visual Installer** | Core & Setup | *Pending* | Phase 1 |
| **Phase 2: Auth, RBAC & Admin Dashboard** | Management | *Pending* | Phase 2 |
| **Phase 3: Schema & Custom Post Types** | Data Engine | *Pending* | Phase 3 |
| **Phase 4: Block Editor & Media Library** | Publishing | *Pending* | Phase 4 |
| **Phase 5: Astro Theme & Public Renderer** | Presentation | *Pending* | Phase 5 |
| **Phase 6: Plugin Architecture & Forms** | Extensibility | *Pending* | Phase 6 |
