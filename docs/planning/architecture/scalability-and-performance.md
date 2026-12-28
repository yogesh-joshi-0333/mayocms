> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Scalability & Performance Strategy (scalability-and-performance.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines the caching strategies, query optimization techniques, concurrency controls, and memory management policies that allow Mayo to deliver world-class performance.

---

## 1. Multi-Tier Caching Architecture

```
[ Incoming Request ]
         |
         v
+-----------------------------------------------------------------------------------+
| Tier 1: In-Memory LRU Route Cache (Cache-Control: public, s-maxage=600)           |
| * Stores compiled HTML for high-traffic public pages (Home, Blog List, Static)   |
| * Cache Key: URL path + Normalized Query String                                   |
| * Eviction: Immediate invalidation upon post update/publish via Event Bus        |
+-----------------------------------------------------------------------------------+
         | (Cache Miss)
         v
+-----------------------------------------------------------------------------------+
| Tier 2: In-Memory Metadata & Settings Cache                                       |
| * Stores site settings, active post types, and custom field definitions           |
| * Zero database queries required for routing checks and permission checks         |
+-----------------------------------------------------------------------------------+
         | (Requires Post Data)
         v
+-----------------------------------------------------------------------------------+
| Tier 3: SQLite Query Engine with Indexed Lookups                                  |
| * Prepared statements via `better-sqlite3`                                        |
| * Zero disk seek latency on hot queries due to SQLite page cache (64MB)           |
+-----------------------------------------------------------------------------------+
```

---

## 2. SQLite Concurrency & Tuning (Write-Ahead Logging)

In standard rollback journal mode, SQLite locks the entire database on write. To achieve high concurrent throughput, Mayo initializes SQLite with:

```sql
-- Enable Write-Ahead Logging: Concurrent readers never block writers; writers do not block readers
PRAGMA journal_mode = WAL;

-- Checkpoint WAL file periodically (at 1000 pages)
PRAGMA wal_autocheckpoint = 1000;

-- Optimize disk sync frequency for speed with crash safety
PRAGMA synchronous = NORMAL;

-- Allocate 64MB memory cache for SQLite database pages
PRAGMA cache_size = -64000;

-- Store temporary tables and indexes in memory
PRAGMA temp_store = MEMORY;

-- Wait up to 5000ms for busy lock contention before failing
PRAGMA busy_timeout = 5000;
```

---

## 3. Core Web Vitals & Zero-JS Architecture

* **Astro Zero-JS Compilation**: Astro strips all framework JavaScript (React, Vue, Svelte) from static content components. The visitor receives 100% lightweight HTML and CSS.
* **Selective Islands Hydration**: Client JavaScript is loaded strictly when explicitly declared:
  ```astro
  <!-- Zero JS loaded -->
  <HeroBlock title={post.title} />

  <!-- JavaScript loads only when widget scrolls into visitor view -->
  <CommentsSection client:visible postId={post.id} />
  ```
* **Font Optimization**: Fonts are self-hosted in `woff2` format and preloaded in the `<head>` to prevent Flash of Unstyled Text (FOUT) and layout shifts (CLS = 0.00).

---

## 4. Query & Indexing Standards

* Every query on `posts` filters by `(post_type_slug, slug)` which is covered by a composite unique index.
* Revisions and media queries always filter by indexed foreign keys (`post_id`, `uploaded_by`).
* Pagination enforces hard maximums (`limit <= 100`) to prevent out-of-memory errors on bulk API queries.
