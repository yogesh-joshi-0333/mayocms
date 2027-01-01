# WordPress compatibility matrix

Mayo answers a WordPress-shaped REST API at `/wp-json/wp/v2` so existing content tools and
clients can talk to it. This page is the exact surface: it is checked against the code matrix in
`packages/core/src/server/routes/wp-compat.ts` by
`packages/core/tests/integration/wp-compat-matrix.test.ts`, which calls every route below.

- A **supported** route answers as itself and is listed in the discovery index (`GET /wp-json`).
- A **known but unsupported** WordPress route answers `501` with the envelope
  `{ code: 'mayo_not_implemented', message, data: { status: 501 } }`, so a client can tell
  'not implemented' apart from a wrong address.
- An **unknown** address keeps the WordPress `404` `rest_no_route` envelope.
- A method Mayo does not offer on a supported path (for example `DELETE /wp-json/wp/v2/posts`)
  answers `405` `rest_no_route` with an `Allow` header listing the methods it does answer.
- Dynamic routes are not rows below: a custom post type gets the posts endpoints under its own
  slug, and a public model is readable at `GET /wp-json/wp/v2/<model>` and
  `GET /wp-json/wp/v2/<model>/<id>` (read-only).
- Authentication is a session cookie or an application password (HTTP Basic), as in WordPress.

## Supported

| Method | Path | Who may call it |
|---|---|---|
| GET | `/wp-json` | anyone |
| GET | `/wp-json/wp/v2/types` | anyone |
| GET | `/wp-json/wp/v2/types/:slug` | anyone |
| GET | `/wp-json/wp/v2/statuses` | anyone |
| GET | `/wp-json/wp/v2/statuses/:slug` | anyone |
| GET | `/wp-json/wp/v2/taxonomies` | anyone |
| GET | `/wp-json/wp/v2/taxonomies/:slug` | anyone |
| GET | `/wp-json/wp/v2/users` | anyone (public fields); users:manage sees more |
| GET | `/wp-json/wp/v2/users/:id` | anyone (public fields); users:manage sees more |
| GET | `/wp-json/wp/v2/users/me` | signed in |
| GET | `/wp-json/wp/v2/users/me/application-passwords` | signed in (session) |
| POST | `/wp-json/wp/v2/users/me/application-passwords` | signed in (session) |
| DELETE | `/wp-json/wp/v2/users/me/application-passwords/:uuid` | signed in (session) |
| GET | `/wp-json/wp/v2/settings` | settings:manage |
| POST | `/wp-json/wp/v2/settings` | settings:manage |
| GET | `/wp-json/wp/v2/search` | anyone (published, public) |
| GET | `/wp-json/wp/v2/comments` | anyone (approved); comments:moderate sees more |
| POST | `/wp-json/wp/v2/comments` | anyone (moderation rules apply) |
| GET | `/wp-json/wp/v2/comments/:id` | anyone (approved); comments:moderate sees more |
| POST | `/wp-json/wp/v2/comments/:id` | comments:moderate |
| PUT | `/wp-json/wp/v2/comments/:id` | comments:moderate |
| PATCH | `/wp-json/wp/v2/comments/:id` | comments:moderate |
| DELETE | `/wp-json/wp/v2/comments/:id` | comments:moderate |
| GET | `/wp-json/wp/v2/menus` | posts:read |
| POST | `/wp-json/wp/v2/menus` | settings:manage |
| GET | `/wp-json/wp/v2/menus/:id` | posts:read |
| POST | `/wp-json/wp/v2/menus/:id` | settings:manage |
| PUT | `/wp-json/wp/v2/menus/:id` | settings:manage |
| PATCH | `/wp-json/wp/v2/menus/:id` | settings:manage |
| DELETE | `/wp-json/wp/v2/menus/:id` | settings:manage |
| GET | `/wp-json/wp/v2/menu-locations` | anyone |
| GET | `/wp-json/wp/v2/menu-items` | posts:read |
| POST | `/wp-json/wp/v2/menu-items` | settings:manage |
| POST | `/wp-json/wp/v2/menu-items/:id` | settings:manage |
| PUT | `/wp-json/wp/v2/menu-items/:id` | settings:manage |
| PATCH | `/wp-json/wp/v2/menu-items/:id` | settings:manage |
| DELETE | `/wp-json/wp/v2/menu-items/:id` | settings:manage |
| GET | `/wp-json/wp/v2/categories` | anyone |
| POST | `/wp-json/wp/v2/categories` | terms permission |
| GET | `/wp-json/wp/v2/categories/:id` | anyone |
| POST | `/wp-json/wp/v2/categories/:id` | terms permission |
| PUT | `/wp-json/wp/v2/categories/:id` | terms permission |
| PATCH | `/wp-json/wp/v2/categories/:id` | terms permission |
| DELETE | `/wp-json/wp/v2/categories/:id` | terms permission |
| GET | `/wp-json/wp/v2/tags` | anyone |
| POST | `/wp-json/wp/v2/tags` | terms permission |
| GET | `/wp-json/wp/v2/tags/:id` | anyone |
| POST | `/wp-json/wp/v2/tags/:id` | terms permission |
| PUT | `/wp-json/wp/v2/tags/:id` | terms permission |
| PATCH | `/wp-json/wp/v2/tags/:id` | terms permission |
| DELETE | `/wp-json/wp/v2/tags/:id` | terms permission |
| GET | `/wp-json/wp/v2/media` | anyone (public media); media roles see more |
| POST | `/wp-json/wp/v2/media` | media:upload |
| GET | `/wp-json/wp/v2/media/:id` | anyone (public media); media roles see more |
| POST | `/wp-json/wp/v2/media/:id` | media:upload |
| PUT | `/wp-json/wp/v2/media/:id` | media:upload |
| PATCH | `/wp-json/wp/v2/media/:id` | media:upload |
| DELETE | `/wp-json/wp/v2/media/:id` | media:delete |
| GET | `/wp-json/wp/v2/posts` | anyone (published); signed-in roles see more |
| POST | `/wp-json/wp/v2/posts` | posts:create |
| GET | `/wp-json/wp/v2/posts/:id` | anyone (published); signed-in roles see more |
| POST | `/wp-json/wp/v2/posts/:id` | posts:update |
| PUT | `/wp-json/wp/v2/posts/:id` | posts:update |
| PATCH | `/wp-json/wp/v2/posts/:id` | posts:update |
| DELETE | `/wp-json/wp/v2/posts/:id` | posts:delete |
| GET | `/wp-json/wp/v2/posts/:id/revisions` | posts:update |
| GET | `/wp-json/wp/v2/posts/:id/autosaves` | posts:update |
| POST | `/wp-json/wp/v2/posts/:id/autosaves` | posts:update |
| GET | `/wp-json/wp/v2/pages` | anyone (published); signed-in roles see more |
| POST | `/wp-json/wp/v2/pages` | posts:create |
| GET | `/wp-json/wp/v2/pages/:id` | anyone (published); signed-in roles see more |
| POST | `/wp-json/wp/v2/pages/:id` | posts:update |
| PUT | `/wp-json/wp/v2/pages/:id` | posts:update |
| PATCH | `/wp-json/wp/v2/pages/:id` | posts:update |
| DELETE | `/wp-json/wp/v2/pages/:id` | posts:delete |
| GET | `/wp-json/wp/v2/pages/:id/revisions` | posts:update |
| GET | `/wp-json/wp/v2/pages/:id/autosaves` | posts:update |
| POST | `/wp-json/wp/v2/pages/:id/autosaves` | posts:update |

## Known but not implemented (501)

| Method | Path | Who may call it |
|---|---|---|
| POST | `/wp-json/wp/v2/users` | not implemented |
| POST | `/wp-json/wp/v2/users/:id` | not implemented |
| DELETE | `/wp-json/wp/v2/users/:id` | not implemented |
| GET | `/wp-json/wp/v2/menu-items/:id` | not implemented |
| GET | `/wp-json/wp/v2/blocks` | not implemented |
| GET | `/wp-json/wp/v2/block-types` | not implemented |
| GET | `/wp-json/wp/v2/themes` | not implemented |
| GET | `/wp-json/wp/v2/plugins` | not implemented |
| GET | `/wp-json/wp/v2/widgets` | not implemented |
| GET | `/wp-json/wp/v2/sidebars` | not implemented |
| GET | `/wp-json/wp/v2/templates` | not implemented |
