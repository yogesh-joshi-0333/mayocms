> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Architecture Decision Records Index (ADR.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document indexes all formal Architecture Decision Records (ADRs) for Mayo. Each record documents a significant architectural decision, alternatives considered, justification, and long-term implications.

---

## Decision Register

| ADR ID | Decision Title | Status | Date | Primary Impact Area |
| :--- | :--- | :---: | :---: | :--- |
| [ADR-001](records/ADR-001-hybrid-express-astro-runtime.md) | **Unified Single-Process Express + Astro SSR Runtime** | **Accepted** | 2026-11-25 | Core Server, Deployment |
| [ADR-002](records/ADR-002-sqlite-default-storage-with-drizzle.md) | **Embedded SQLite as Default Engine with Drizzle ORM** | **Accepted** | 2026-11-25 | Database & Persistence |
| [ADR-003](records/ADR-003-tiptap-block-content-schema.md) | **TipTap Headless Block Schema for Content Authoring** | **Accepted** | 2026-11-25 | Content Studio, Publishing |
| [ADR-004](records/ADR-004-hook-based-plugin-architecture.md) | **Hook & Filter Event Bus for Modular Extensibility** | **Accepted** | 2026-11-25 | Plugin Architecture |
| [ADR-005](records/ADR-005-white-label-theming-strategy.md) | **100% White-Label Theming & Dynamic CSS Variables** | **Accepted** | 2026-11-25 | Admin UI, Frontend Themes |
