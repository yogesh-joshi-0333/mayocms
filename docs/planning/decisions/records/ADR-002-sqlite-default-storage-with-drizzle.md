> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# ADR-002: Embedded SQLite as Default Engine with Drizzle ORM

**Status**: Accepted  
**Date**: 2026-11-25  
**Deciders**: Principal Architect, Database Engineer  

---

## 1. Context & Problem Statement
A major friction point with WordPress installation is the mandatory creation and configuration of a MySQL database, user, password, and permissions. For many small-to-medium businesses and content sites, this requires technical expertise or hosting cPanel intervention. We need an out-of-the-box storage engine that requires zero installation, while still supporting scalable production databases when requested.

## 2. Decision
1. Use **SQLite via `better-sqlite3` in Write-Ahead Logging (`WAL`) mode** as the out-of-the-box default storage engine.
2. Abstract all data models and migrations using **Drizzle ORM** (`drizzle-orm` + `drizzle-kit`).
3. Allow users to switch to external PostgreSQL or MySQL simply by supplying a connection string (`DATABASE_URL`) during setup or via environment variable.

## 3. Alternatives Considered
1. **Mandatory MySQL/MariaDB (WordPress Paradigm)**:
   * *Rejected*: Fails the "zero external dependencies" constraint for initial 5-minute setup.
2. **MongoDB / NoSQL Engine**:
   * *Rejected*: Poor fit for relational schema builder (Custom Post Types, taxonomies, relational fields, and RBAC join tables).

## 4. Consequences & Trade-offs
* **Positive**: The entire database is a single local file (`data/mayo.db`). Instant zero-ops install; WAL mode delivers > 150 writes/sec and > 1,200 reads/sec.
* **Negative**: SQLite does not support horizontal multi-server clustering without LiteFS or network volumes. Users requiring multi-instance scaling must configure PostgreSQL/MySQL.
