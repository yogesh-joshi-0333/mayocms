> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Performance Tuning & Optimization Guide (performance-guide.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document outlines memory profiling, SQLite optimization, Astro rendering efficiency, and caching guidelines for Mayo.

---

## 1. Node.js Memory & Event Loop Health

* **Baseline Memory Footprint**: The unified process targets `< 150 MB` RSS idle memory and `< 300 MB` under sustained load (500 req/sec).
* **Non-Blocking Principle**: Long-running CPU operations (e.g., Sharp image processing) must be queued or executed via thread pools to avoid blocking Express request handling.
* **Stream Handling**: Large files served from `uploads/` must use Node.js read streams (`fs.createReadStream()`) rather than buffering full files into memory (`fs.readFileSync()`).

---

## 2. SQLite Performance Optimization Checklist

1. **Always use Prepared Statements**: Drizzle ORM pre-compiles parameterized SQL queries, eliminating query re-parsing overhead.
2. **Batch Multiple Inserts**: When inserting multiple custom fields or tags, wrap statements in a single transaction:
   ```typescript
   db.transaction((tx) => {
     for (const field of fields) {
       tx.insert(postCustomFields).values(field).run();
     }
   });
   ```
3. **WAL Mode Checkpoint Tuning**: Ensure WAL files do not grow unbounded by maintaining `PRAGMA wal_autocheckpoint = 1000;`.

---

## 3. Core Web Vitals Auditing Checklist

* **LCP (< 1.2s)**: Featured hero images must include `fetchpriority="high"` and responsive `srcset` with WebP format.
* **FID / TBT (< 50ms)**: Keep the page zero-JS. Use client islands (`client:visible` or `client:idle`) only for interactive widgets.
* **CLS (0.00)**: All `<img>` tags rendered by Astro must declare explicit `width` and `height` attributes matching original aspect ratios.
