# Area E: API Design

## 1. REST `/api/v1/*` Consistency, Errors, Pagination & Versioning

- **Envelope consistency:** Most `/api/v1/*` endpoints return a consistent envelope:
  - Success: `{ success: true, data: ..., meta: { timestamp, version: '1.0.0' } }`
  - Error: `{ success: false, error: { code, message, httpStatus, details? }, meta: { timestamp, version: '1.0.0' } }`
- **Pagination inconsistencies (`CONFIRMED`):**
  - `GET /api/v1/content/:postType` and `GET /api/v1/models/:model` return `{ items, pagination: { total, page, limit, totalPages } }`.
  - `GET /api/v1/users` (`routes/users.ts:421-442`) has **no pagination at all**—returns `{ items }` for the entire table.
  - `GET /api/v1/search` (`routes/search.ts:24`) takes `limit` with **no upper bound** and no `page`/cursor.
  - `GET /api/v1/tools/jobs` (`routes/tools.ts`) returns `{ items }` with `limit` capped at 200, no `total` or `page`.
  - `GET /api/v1/payments/orders` (`routes/payments.ts:97`) uses `limit` + `offset`, whereas `content-dynamic.ts` and `models.ts` use `page` + `limit`.
- **Filtering & sorting:** `models.ts` supports `?search=`, `?sort=`, and `?field=value` filters; `content-dynamic.ts` supports `status`, `search`, `page`, `limit`, but lacks arbitrary custom-field filtering or keyset cursors.
- **Versioning & stability promise (`CONFIRMED`):** Routes are mounted under `/api/v1`, but `README.md:14` states APIs can still change in beta; there is no OpenAPI/Swagger spec generated for `/api/v1/*` (only `plugin.schema.json` for `plugin.json` and MCP tool schemas).

---

## 2. WordPress-Compatible API (`/wp-json/wp/v2/*`)

Audited `packages/core/src/server/routes/wp-v2.ts` (1,149 lines) and `tests/integration/wp-v2-api.test.ts`:

### What works
- Supports `/wp/v2/posts`, `/wp/v2/pages`, `/wp/v2/categories`, `/wp/v2/tags`, `/wp/v2/media`, `/wp/v2/users`, `/wp/v2/settings`, `/wp/v2/types`, `/wp/v2/taxonomies`, and Model Builder models under `/wp/v2/<model>`.
- Exposes integer `wp_id` (monotonic, never reused on delete), `_fields`, `_embed`, `context=edit`, `X-WP-Total`, `X-WP-TotalPages`, `Link` pagination headers, Application Passwords (Basic Auth), raw-body media upload with `Content-Disposition`, and WP error format (`{ code, message, data: { status } }`).

### Where it diverges from WordPress (`CONFIRMED` / `LIKELY`)
1. **No Gutenberg block comment serialization (`CONFIRMED`):** `wp-v2.ts:80-84` (`htmlOrTextToBlocks`) strips all HTML tags (`rawContent.replace(/<[^>]+>/g, ' ')`) into a single plain-text TipTap paragraph when creating/updating posts via `wp/v2`. Any WordPress client sending HTML headings, lists, links, or Gutenberg `<!-- wp:... -->` blocks loses all formatting on write!
2. **Missing standard WP REST endpoints (`LIKELY`):** No `/wp/v2/comments` (Mayo comments are only on `/api/v1/comments`), no `/wp/v2/posts/:id/revisions`, no `/wp/v2/search`, no `/wp/v2/block-types`, no `/wp/v2/themes`, no `/wp/v2/plugins`, and no `/wp-json` full discovery index with route schemas.
3. **No `meta` / ACF-style custom fields write support on `/wp/v2/posts` (`LIKELY`):** Custom fields are managed via `/api/v1/content/:postType`, not standard WP `meta` / `acf` REST payloads.
4. **No OAuth / JWT / Cookie+Nonce (`X-WP-Nonce`) (`CONFIRMED`):** Only Mayo session cookies (with Origin/Referer CSRF check) and Application Passwords (Basic Auth) are supported.
