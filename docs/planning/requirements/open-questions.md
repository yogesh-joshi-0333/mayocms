> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Open Questions & Decision Backlog (open-questions.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document tracks unresolved technical decisions, architectural questions, and trade-offs. Each item includes its unique identifier, impact assessment, designated owner, and resolution status.

---

## Active & Resolved Questions

| ID | Topic | Description & Impact | Impact Level | Owner | Status | Resolution / Path Forward |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **OQ-001** | **Astro Middleware vs Proxy Integration** | Should Astro be mounted as Express middleware using `@astrojs/node` or run as an internal sub-service proxied by Express? | High | Principal Architect | **RESOLVED** | Selected `@astrojs/node` in `middleware` mode. Runs within the exact same event loop, eliminating HTTP proxy latency and port contention. Documented in [ADR-001](../decisions/records/ADR-001-hybrid-express-astro-runtime.md). |
| **OQ-002** | **SQLite vs MySQL/PostgreSQL as Default** | Will SQLite scale for users with high concurrent write volume? | High | Database Architect | **RESOLVED** | Default to SQLite with WAL mode (`better-sqlite3`). Provides > 150 writes/sec and > 1,200 reads/sec, which covers 95% of typical CMS sites. Provide pluggable PostgreSQL/MySQL adapter via Drizzle for high-traffic sites. Documented in [ADR-002](../decisions/records/ADR-002-sqlite-default-storage-with-drizzle.md). |
| **OQ-003** | **Plugin Sandbox Isolation** | Should third-party plugins run in Node.js `worker_threads` / VM2 or in the main process? | Medium | Security Architect | **DEFERRED (Phase 6)** | For MVP (Phase 1–5), core plugins run within the main process with strict error boundary wrappers. In Phase 6, evaluate Worker Threads for untrusted third-party code isolation. |
| **OQ-004** | **Admin Dashboard SPA vs Server-Rendered** | Should the `/admin` interface be rendered via Astro SSR or built as a dedicated React SPA? | Medium | Frontend Lead | **RESOLVED** | Build `/admin` as a fast React Single Page Application (SPA). The administrative interface has dense interactive states (drag-and-drop block trees, media selectors, live form builders) that benefit from client-side state management. |
| **OQ-005** | **Live Preview Architecture** | How does an editor preview unpublished draft posts in the Astro theme without creating publicly visible URLs? | Medium | Full-Stack Lead | **PROPOSED** | Implement signed preview tokens via `/api/v1/preview?token=xyz`. Astro SSR validates the token against the draft revision in the database and renders the preview with an interactive "Draft Preview" overlay. |
