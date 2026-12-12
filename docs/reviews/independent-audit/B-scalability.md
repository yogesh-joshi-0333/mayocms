# Area B: Scalability & Performance

## 1. Empirical Benchmark Results (SQLite: 1k, 100k, 1M Posts + 10k Users)

Benchmarked on Windows (Node `v26.13.1`) against a local `createApp` HTTP server with real Drizzle migrations, Argon2id/session auth, and `posts_fts` FTS5 index populated. Note: PostgreSQL was not available locally (no `psql`, `pg_ctl`, or `docker` installed).

| Endpoint / Operation | 1k Posts (p50 / p95) | 100k Posts (p50 / p95) | 1M Posts (p50 / p95) | Memory (RSS / Heap) |
|---|---|---|---|---|
| `GET /` (warm cache) | 7.7ms / 17.2ms | 5.2ms / 346.4ms | 6.0ms / **3,935.4ms** | 241 MB / 56 MB |
| `GET /post/bench-post-500` (single) | 52.2ms / 66.2ms | 20.5ms / 26.8ms | 27.4ms / 30.2ms | 243 MB / 57 MB |
| `GET /?q=nebula` (public search) | 40.2ms / 50.8ms | 261.2ms / 460.4ms | **4,608.6ms / 5,677.8ms** | 242 MB / 57 MB |
| `GET /api/v1/search?q=nebula` | 15.2ms / 56.8ms | **1,621.4ms / 2,485.9ms** | **18,368.1ms / 31,630.5ms** | 237 MB / 56 MB |
| `GET /api/v1/content/post?page=1&limit=20` | 19.1ms / 67.7ms | 306.9ms / 700.4ms | **6,014.6ms / 7,053.6ms** | 237 MB / 57 MB |
| `GET /api/v1/content/post?page=deep&limit=20` | 17.5ms / 26.3ms | **1,098.3ms / 1,252.2ms** | **15,976.8ms / 16,641.6ms** | 235 MB / 56 MB |
| `GET /api/v1/users` (10k users, unbounded) | 159.5ms / 368.7ms (2.24 MB) | 244.7ms / 543.9ms (2.24 MB) | 270.4ms / 323.3ms (2.24 MB) | 293 MB / 61 MB |
| `GET /api/v1/users/roles` | 33.2ms / 48.3ms | 25.3ms / 45.4ms | 31.9ms / 44.7ms | 289 MB / 65 MB |
| `GET /sitemap.xml` (500 URLs) | 590.4ms / 950.4ms | 757.5ms / 840.5ms | **4,392.1ms / 4,506.3ms** | 324 MB / 84 MB |

> **Critical observation:** Because `better-sqlite3` is synchronous, the **18.4s–31.6s** `/api/v1/search` latency and **6.0s–16.6s** `/api/v1/content/post` latency at 1M posts **completely freeze the Node.js event loop** for all concurrent users.

---

## 2. Root Causes Found in Code

1. **Missing composite indexes on `posts` (`CONFIRMED`)**
   - `packages/core/src/server/db/schema.ts:230-238` has individual indexes on `status`, `authorId`, `publishedAt`, and a duplicate index on `(postTypeSlug, slug)` (`uq_posts_type_slug` + `idx_posts_type_slug`).
   - It has **no composite index** on `(status, is_sticky, published_at, created_at)` or `(post_type_slug, status, is_sticky, published_at)`, causing full-table scans + temp B-tree sorts on `GET /`, `GET /api/v1/content/:postType`, and `GET /sitemap.xml`.
   - `posts.parentId` (`schema.ts:220`) also has no index.

2. **N+1 queries in custom-field hydration (`CONFIRMED`)**
   - `routes/content-dynamic.ts:119-135` (`hydrateCustomFieldsForPosts`) loops over `postIds` and runs `SELECT * FROM post_custom_fields WHERE post_id = ?` once per post.
   - `services/content/public-content-service.ts:435-471` (`hydratePostCustomFields`) is worse: for every post in `getPublishedPosts` (including the 500 posts in `/sitemap.xml`!) and `getPublishedPostsByTerm`, it runs **3 queries per post** (`custom_post_types`, `custom_field_definitions`, `post_custom_fields`). That is **1,500+ queries** just to generate `/sitemap.xml`.

3. **Unbounded queries (`CONFIRMED`)**
   - `routes/users.ts:421-442`: `GET /api/v1/users` selects every user row with **no `limit`, `offset`, or pagination**. At 10k users it returns a 2.24 MB JSON payload; at 100k+ users it risks OOM and response timeouts.
   - `routes/users.ts:123-137`: `GET /api/v1/users/roles` loads every user's `roleId` into Node memory to count roles instead of using `GROUP BY role_id`.
   - `routes/search.ts:24`: `limit` is parsed from `req.query.limit` with **no upper bound** (`?limit=1000000` is accepted).
   - `public-content-service.ts:258-280`: `getPublishedPostsByTerm` has **no `.limit()`**, loading all posts in a category/tag into memory.

4. **FTS5 search scaling & per-request index check (`CONFIRMED`)**
   - `services/content/search-service.ts:154` calls `ensureFtsIndex(sqlite)` (`CREATE VIRTUAL TABLE IF NOT EXISTS` + `SELECT count(*) FROM posts_fts`) on **every search request**.
   - `searchPublishedFts` orders by `rank` (BM25) + computes `snippet()` across all matching FTS5 rows before `LIMIT`, causing 18.4s p50 / 31.6s p95 at 1M posts when a term matches many documents.

5. **Deep `OFFSET` pagination (`CONFIRMED`)**
   - `content-dynamic.ts` and `model-service.ts` use `LIMIT ... OFFSET ...` + `COUNT(*)`. At 1M posts, deep pages hit 16.0s p50. Keyset/cursor pagination is not supported.

6. **Multi-server & caching bottlenecks (`CONFIRMED`)**
   - `route-cache.ts:23-24`: Hardcoded 200-entry in-memory LRU (`publicRouteCache`). With `MAYO_SHARED_STATE=db`, `invalidateAll()` wipes the entire cache across all nodes every 2 seconds (`VERSION_CHECK_MS = 2_000`) whenever any single post is edited, causing thundering-herd SSR cache misses.
   - `media-service.ts` / `routes/media.ts:93-95`: Uses `multer.memoryStorage()`, buffering full uploads in RAM before Sharp processing (which itself runs synchronously on the main/libuv thread pool).
   - `job-queue.ts`: Polls SQLite/DB for jobs; `execTransaction` (`async-adapter.ts:22-23`) globally serializes all SQLite transactions in-process via a promise chain.
