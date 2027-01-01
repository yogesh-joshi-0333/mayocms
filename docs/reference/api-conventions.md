# REST API conventions

The REST API lives under `/api/v1`. A machine-readable OpenAPI 3.1 description is served at **`GET /api/openapi.json`** (also `GET /api/v1/openapi.json`), with an offline explorer page at **`/api/docs`** (static HTML, no script, no outside files) (committed as `packages/core/openapi/openapi.json`).

## Keeping the description current

The description is generated from the route declarations in `packages/core/src/server/routes`.
After adding, removing or renaming a route (or changing its `requirePermission(...)`), run:

```
npm run openapi:gen -w mayocms
```

and commit the result. The unit test `tests/unit/openapi-drift.test.ts` fails in CI when the committed file is out of date, or when a new route file is neither mounted in `ROUTE_MOUNTS` nor listed in `ROUTE_FILES_EXCLUDED` (`src/server/http/openapi.ts`).

Each operation lists its path parameters, the permissions it needs (`x-permissions`), whether it needs a login (`security`), and the name of the zod schema it validates the body with (`x-request-schema`). The `/wp-json/wp/v2` compatibility API is a separate surface and is not described here.

## Envelope

Success: `{ "success": true, "data": ..., "meta": { "timestamp", "version" } }`.
Error: `{ "success": false, "error": { "code", "message", "details?", "httpStatus" }, "meta": {...} }`. See `src/server/http/respond.ts`.

## Pagination

List endpoints accept `page` (from 1) and `limit` (`perPage` is an alias; defaults and
caps vary per list, commonly default 50, maximum 200) and return pagination next to the
items, with an RFC 8288 `Link` header. Lists on the shared contract also accept a
whitelisted `sort=` (`-name` for descending, or `order=asc|desc`), `fields=` sparse
fieldsets (`id` is always kept), and — where offered — an opaque `cursor=`/`nextCursor`
keyset walk. An unknown sort, order or field, a malformed cursor, or a repeated
parameter (`?sort=a&sort=b`) is a 422 `VALIDATION_ERROR` with `error.details` naming
each bad parameter; it is never silently ignored.

## Filtering

Filters are plain query parameters on the list endpoint (for example `status`, `search`). Unknown values are ignored or rejected with a `VALIDATION_ERROR` (400), depending on the endpoint's zod schema.

## Authentication

A session cookie (name from `SESSION_COOKIE_NAME`) or an application password. Mutating requests from a browser are checked against the site origin (CSRF guard).

## Idempotency

A signed-in write (`POST`, `PUT`, `PATCH`, `DELETE`) may send an
`Idempotency-Key` header (1-255 characters of letters, digits, `.`, `_`,
`:` or `-`). The first answer is stored for 24 hours, scoped to that user
(and application password): a retry with the same key and the same request
replays it with `Idempotency-Replayed: true` instead of running the write
twice. The same key with a different request answers 422
`IDEMPOTENCY_KEY_REUSED`; a copy that arrives while the first still runs
answers 409 `IDEMPOTENCY_IN_PROGRESS` with `Retry-After`. The `If-Match`
precondition is part of the request identity, so the same key under a different
precondition is a 422, never a replay that skips the guard; replays carry
`Cache-Control: private, no-store`. A malformed key
answers 400 `IDEMPOTENCY_KEY_INVALID`. Anonymous requests, sign-in and
setup endpoints, payment webhooks and file uploads are never stored, and
neither are answers that set a cookie, carry `Cache-Control: no-store`
(such as a shown-once webhook secret, an invite link, or a privacy
export), or fail with 401, 403, 408, 429 or 5xx — a retry after fixing the cause really runs,
and a no-store body is never kept in the database.

## ETags and If-Match

Single-record reads carry a strong `ETag`; send it back as `If-None-Match` to
revalidate (304 when unchanged), or as `If-Match` on a write to guard against
overwriting a newer version (412 `PRECONDITION_FAILED`, nothing written). `If-Match`
uses strong comparison: a weak tag (`W/"…"`) never satisfies it. No `If-Match`
header means no guard, as before.

## Versioning

`/api/v1` is stable within a major version. Deprecated endpoints send `Deprecation`, `Sunset` and `Link` headers (`http/api-version.ts`).
