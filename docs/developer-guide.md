# Mayo Developer Guide: site config, MVC folders, CLI

**Status:** pre-release (v0.1). Code: `config/site-config.ts`, `site-app.ts`, `services/routes/no-code-routes.ts`, `services/schema/model-files.ts`, `cli.ts`, `services/db/db-switch.ts`, `services/db/site-migrations.ts`. If code and doc disagree, the code wins and this file must be fixed in the same PR.

All files below live in the **site folder** (`MAYO_SITE_DIR`; an installed site's own folder; `<repo>/site/` when running from the repo). Each code file can be `.ts`, `.js` or `.mjs`. `.ts` needs no build step: Node 26 strips the types. Only use TypeScript syntax that can simply be erased: no `enum`, no `namespace`, no constructor parameter properties (`constructor(private x)`). Site code is loaded at startup. **Hot reload (development):** when `NODE_ENV` is not `production` (or with `mayo dev`), Mayo watches `routes.*`, `controllers/`, `middleware/`, `views/` and `models/`; after a save it rebuilds the developer router and swaps it in between requests, and applies non-destructive `models/` changes. If the new code fails to load, the previous router keeps serving and the error is logged. Only the changed site files are re-imported: helper files that a controller imports stay cached until a restart. In production nothing is watched; **restart Mayo after changing site code**.

## 1. `mayo.config.ts`

```ts
import { defineConfig } from 'mayocms';

export default defineConfig({
  port: 5000,
  host: '0.0.0.0',
  siteUrl: 'https://example.com',
  database: { client: 'sqlite', path: './data/mayo.db' }, // or { client: 'postgres' | 'mysql', url: 'postgres://…' | 'mysql://…' }
  uploadsDir: './uploads',
  logLevel: 'info',
});
```

| Option | Same as |
|---|---|
| `port`, `host`, `siteUrl` | `PORT`, `HOST`, `SITE_URL` |
| `database.client` / `.url` / `.path` | `DATABASE_CLIENT` / `DATABASE_URL` / `DATABASE_PATH` |
| `uploadsDir`, `logLevel` | `UPLOADS_DIR`, `LOG_LEVEL` |

- Environment variables and `.env` **win** over the config file. (Sites made with `create-mayo` set `PORT` in `.env`.)
- Relative paths are relative to the site folder.
- Unknown options or bad values stop startup with a message naming the file and the option.
- The active theme and plugins are still chosen in the admin (they are stored in the database).
- `create-mayo` writes a starter `mayo.config.ts`.

## 2. MVC folders

```
my-site/
  routes.ts            # route table (default export)
  controllers/         # ProductController.ts
  middleware/          # requireVip.ts
  views/               # product/show.html
  models/              # mayo-models.d.ts from `mayo generate:types`; Model Builder models live in the database (§4)
  migrations/          # your own SQL, run by `mayo db:migrate`
```

### `routes.ts`

```ts
import type { RouteDefinition } from 'mayocms';

export default [
  { method: 'GET', path: '/products/:slug', controller: 'ProductController.show' },
  { method: 'POST', path: '/orders', controller: 'OrderController.create', middleware: ['auth', 'rateLimit'] },
] satisfies RouteDefinition[];
```

- `method`: `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. `path`: Express syntax (`:param`).
- `controller`: `<file in controllers/>.<function>`.
- Optional: `name` (unique, e.g. `products.show`; duplicates refuse to load), `group` (literal prefix, e.g. `/shop` + `/orders` serves `/shop/orders`), `where` (param patterns, e.g. `{ id: '[0-9]+' }`; checked before guards and middleware, so a value outside its pattern falls through to the next route without running this route's auth or rate limits), `validate` (below), and `cache` (seconds a shared cache may keep an anonymous GET answer; signed-in answers stay private). `export default defineRoutes([...])` from `mayocms` types the table.
- `validate: { body: { title: 'string', qty: 'int', note: 'string?' }, query: { … }, params: { … } }` is checked before the controller: types are `string`, `number`, `int`, `boolean`, `email`, `url`, `slug`, `string[]`, `number[]` (`?` = optional), values are coerced (`"3"` → `3`), unknown fields are dropped, and a failure answers 422 with `details: [{ path, code, message }]`. A part may instead be any zod-like schema with `safeParse` when the site imports zod itself.
- Paths under Mayo's own prefixes are refused at startup: `/admin`, `/api`, `/setup`, `/wp-json`, `/uploads`, `/_astro`, `/theme-assets`, `/__mayo`, `/robots.txt`, `/sitemap.xml` (and the other core mounts: `/admin-assets` and everything under it, plus the exact core addresses `/healthz`, `/readyz`, `/metrics`, `/csp-report`, `/.well-known/security.txt`, favicons, feeds and paged sitemaps; other `/.well-known/…` addresses such as `assetlinks.json` are yours to answer). A broad pattern such as `/:slug` never answers for them either. A route whose pattern covers a plugin public page (the same shape, or broader, e.g. `/:slug` over a shop's `/cart`) also refuses to load, and a plugin cannot claim a path a developer or no-code route already answers; a `where`-narrowed route only blocks the addresses its pattern lets through.
- `GET /api/v1/routes/table` (`settings:manage`) and `mayo routes:list [--conflicts]` list every route in serving order — core, developer, no-code, plugin pages — with `shadowedBy`/`overlaps` conflicts. Shadowing is coverage, not just the same shape: a broader earlier pattern (`/:slug`, `/docs/*splat`, `/items{/:id}`, a core `/:slug.md`) shadows the narrower routes it answers first, and `where` patterns narrow a developer route in the report.
- Developer routes run after Mayo's security middleware (CSP and other security headers, install guard, the CSRF origin check for cookie-authenticated `POST`/`PUT`/`PATCH`/`DELETE`) and before the theme. A controller that returns nothing and sends nothing falls through to the theme.
- Mistakes (bad route, missing controller file or function, unknown middleware) stop startup with the file and route number.

### Middleware

Built in:

| Name | Effect |
|---|---|
| `auth` | 401 JSON unless signed in |
| `member` | redirect to `/login?next=…` unless signed in |
| `role:<role>` | 401 unless signed in, 403 unless the user has that role (`super-admin` always passes) |
| `rateLimit` | `PUBLIC_RATE_LIMIT_MAX` requests per minute per IP |
| `permission:<permission>` | 401 unless signed in, 403 unless the user holds that permission (`super-admin` always passes) |
| `rateLimit:<n>[/s\|/m\|/h]` | at most `n` requests per second/minute/hour per IP for this route |

Any other name loads `middleware/<name>.ts`:

```ts
import type { ControllerContext } from 'mayocms';

export default async function requireVip(ctx: ControllerContext, next: () => Promise<void>) {
  if (ctx.req.get('x-vip') !== 'yes') return ctx.json({ error: 'not vip' }, 403);
  await next(); // continue; respond (or throw) to stop
}
```

### Controllers

A default-exported class (created once at startup) or object whose functions receive the context:

```ts
import type { ControllerContext } from 'mayocms';

export default class ProductController {
  async show(ctx: ControllerContext) {
    const post = await ctx.theme.getPost('product', ctx.params.slug, ctx.viewer);
    if (!post) return ctx.html('<h1>Not found</h1>', 404);
    ctx.render('product/show', { post });
  }
}
```

| `ctx.` | |
|---|---|
| `req`, `res` | Express request and response |
| `params`, `query`, `body` | route params, query string, parsed JSON/form body |
| `user` | signed-in user (`id`, `username`, `email`, `roleId`, `permissions`, …) or `null` |
| `models` | `list(model, query?)`, `get(model, idOrSlug)`: Model Builder records: `list` and `get` here, `create`, `update` and `delete` too (§4); every call is checked against this user's permission |
| `viewer` | pass to `theme.*` calls so members-only posts unlock for signed-in users |
| `theme` | the theme data API (`getSite`, `getMenu`, `getPosts`, `getPost`, `search`, `getComments`, …; see extension-api.md §2.4) |
| `json(data, status?)`, `html(body, status?)`, `redirect(url, status?)` | responses |
| `render(view, data?, status?)` | renders `views/<view>.html` |
| `header(name, value)`, `cookie(name, value, options?)` | response header; cookie (HttpOnly, SameSite=Lax, `maxAge` in seconds) |
| `back(fallback?, status?)` | redirect to the same-site Referer, else the fallback (never off-site) |
| `notFound(message?)`, `httpError(status, code, message)` | throw an `HttpError` (also exported from `mayocms`); answered as the standard error envelope |
| `file(relativePath, options?)`, `stream(body, contentType, status?)` | send a file from inside the site folder (escaping paths are refused), or a string/Buffer/stream |

Returning a string sends HTML; returning any other value sends JSON. Pages for signed-in users get `Cache-Control: private, no-store`.

### Views

Plain HTML files in `views/`, same `{{token}}` placeholders as HTML-template themes, plus:

- `{{post.title}}`: dotted paths (own properties only); values are **HTML-escaped**.
- `{{{post.html}}}`: inserted as-is. Only for trusted HTML (`ThemePost.html` is already sanitized).
- Missing values render as empty. No loops, conditions or partials: build lists in the controller.
- Inline `<script>` is blocked by the CSP (`script-src 'self'`); serve scripts as files.

## 3. CLI

Run with `npx mayo <command>` in an installed site, or `npm run cli -- <command>` in the repo.

`mayo --help` lists every command and `mayo help <command>` (or `mayo <command> --help`) prints one command's usage without running it. An unknown command or flag is a usage mistake: it exits 2 and names the problem instead of being ignored. Commands that replace data (`backup:restore`, `backup:bundle-restore`, `db:rollback`, `db:switch` (except `--dry-run`), `update`, `update:rollback`) ask for confirmation in a terminal and need `--yes` when there is no terminal (scripts, CI); without it they exit 4 and change nothing. Exit codes: 0 done, 1 failed, 2 usage mistake, 3 `doctor` found a failure, 4 confirmation needed. `doctor`, `db:status`, `backup:list` and `update:status` also speak `--json` for scripts.

| Command | |
|---|---|
| `make:controller <Name> [--force]` | `controllers/<Name>.ts` (PascalCase) |
| `make:middleware <name> [--force]` | `middleware/<name>.ts` (letters and numbers) |
| `make:view <path> [--force]` | `views/<path>.html`, e.g. `product/show` |
| `make:migration <name>` | `migrations/<YYYYMMDDHHMMSS>_<name>.sql` (snake_case) |
| `make:seed <name>` | `seeders/<YYYYMMDDHHMMSS>_<name>.sql` (sample data, run with `db:seed`) |
| `db:migrate` (or `migrate`) | Mayo's migrations, then pending `migrations/*.sql` in name order, each once in a transaction, recorded in `mayo_site_migrations` |
| `db:status [--json]` | Lists Mayo migrations the database has not applied yet; exits 1 when any are pending (for deploy checks), 0 when up to date |
| `db:switch --to postgres\|mysql --url <url> [--force] [--dry-run] [--yes]` | copy all data to PostgreSQL or MySQL / MariaDB, then point `.env` at it |
| `db:switch --to sqlite [--path <file>] [--force] [--dry-run] [--yes]` | copy all data to SQLite (default `data/mayo.db`), then point `.env` at it |
| `make:model <slug> --table [--fields "name:text!,price:decimal,category:belongsTo(category)"] [--public] [--label <Label>]` | Model Builder model with its own table (§4). Without `--table`, `make:model` still creates a post type |
| `make:model <Name> --file [--fields "…"] [--public] [--label <Label>] [--force]` | `models/<name>.ts` with `defineModel` (a code-owned model, §4); `BlogAuthor` → `models/blog_author.ts` |
| `models:sync [--confirm]` | apply `models/*` now; `--confirm` also applies field removals/renames and deletes models whose file is gone (backup first) |
| `dev [--port <n>]` | `start` with `NODE_ENV=development` (hot reload) |
| `generate:types` | post-type types in `src/types/mayo-content.d.ts` and model types in `models/mayo-models.d.ts` |
| `ai:context` | writes `AGENTS.md` (site context for AI tools, see below) into the site folder |
| `ai "<prompt>" [--user <login>] [--json]` | asks the built-in AI assistant (provider, model and key from Admin → AI Policy & Log → Assistant; the key is read from the database and decrypted with `MAYO_SECRET_KEY`), as `--user` (default: the first super admin; editor level needed). Prints the answer and any proposal ids; `--json` prints `{ answer, steps, proposals, stoppedAtLimit }`. Tools run on the server under the AI policy (extension-api.md §3.5) |
| `ai:tool` | lists the AI tools (name, kind, permission, description) |
| `ai:tool <name> [--json '{…}'] [--user <login>] [--ai]` | runs one AI tool and prints the JSON result; as `--user` (default: the first super admin), with that user's permissions. `--ai` runs it as an AI client: the AI policy applies and write tools create a proposal (extension-api.md §3.4) |
| `ai:tools` / `ai:call <name> …` | aliases of `ai:tool` (list) and `ai:tool <name>` (run) |
| `ai:proposals [--status <status>] [--limit <n>] [--json]` | lists AI proposals (default: pending, with expiry dates) |
| `ai:policy [<off\|read\|proposals\|direct>] [--json]` | shows the AI policy, or sets the site mode (role overrides are kept) |
| `ai:audit [--limit <n>] [--json]` | shows the newest AI audit log entries |

Generators never overwrite without `--force` and only accept names that stay inside their folder. `make:model` without `--table`, `make:theme` and `make:plugin` are unchanged.

**`db:switch`** migrates the target, copies every Mayo table through the Drizzle schemas of both engines, checks the row count of every table and (SQLite) the foreign keys, rebuilds the SQLite search index, and only then rewrites `DATABASE_CLIENT` / `DATABASE_URL` / `DATABASE_PATH` in `.env`. Model Builder data (`mayo_models`, `mayo_model_changes`, every `m_<slug>` table and join table) and no-code routes (`mayo_routes`) are copied too: model tables are created on the target with that engine's model DDL (first without relation fields, then rows, then relation columns and join tables, so relations between models never block the copy), and their row counts are checked the same way. It refuses a target that already has Mayo data unless `--force` (which empties the target first, including its model tables). Stop Mayo before switching and restart it afterwards. The old database is left untouched as a fallback. Not copied: your own tables from `migrations/` (run `mayo db:migrate` on the new database to recreate them) and uploads (they stay in `uploads/`). PostgreSQL and MySQL are still experimental.

### `AGENTS.md` for AI tools

`npx mayo ai:context` writes `AGENTS.md` in the site folder: the generated site context (the same as `GET /api/v1/ai/context?format=markdown`, see extension-api.md §3.3: rules for AI assistants, post types, models, taxonomies, menus, theme and template hierarchy, plugins and permissions, developer and no-code routes, APIs, MCP tools) plus a short "How to work on this site" section (folders, commands, `make:*` generators, checks). Coding assistants that read `AGENTS.md` pick it up automatically.

The first line is a marker comment. While it is there, Mayo refreshes the file by itself after a successful change to models, post types, no-code routes, plugins or themes through the API (and after `make:model`). Mayo never overwrites an `AGENTS.md` without the marker: delete the marker line to keep your own version (`ai:context` then refuses to touch it), and a missing file is not recreated until you run `ai:context` again. The file has no secrets, user emails or content titles, but it describes your site's structure; decide yourself whether to commit it.

## Databases

SQLite is the default. PostgreSQL (`DATABASE_CLIENT=postgres`, `DATABASE_URL=postgres://user:pass@host:5432/db`) and MySQL 8.0+ / MariaDB 10.6+ (`DATABASE_CLIENT=mysql`, `DATABASE_URL=mysql://user:pass@host:3306/db`, `mariadb://` also works) are experimental. The setup wizard offers them when `MAYO_EXPERIMENTAL_POSTGRES=1` / `MAYO_EXPERIMENTAL_MYSQL=1` is set; `mayo start` runs the right migrations (`pg-migrations/` or `mysql-migrations/`) on startup. Backups and restore work on every engine (see Backups below); the raw database tools still need SQLite.

MySQL / MariaDB notes:

- Create the database first, with `utf8mb4` (`CREATE DATABASE mayo CHARACTER SET utf8mb4`). Mayo's tables are created as InnoDB `utf8mb4` and need no other server settings.
- Text comparisons use the server's default case-insensitive collation: usernames, emails and slugs that differ only in case (or accents) count as duplicates, and `db:switch` from SQLite fails on such rows. Slugs, keys and other indexed columns are limited to 255 characters (redirect paths 768).
- Search uses a FULLTEXT index on post title, excerpt and body text (natural language mode; the body text is the generated column `posts.content_text`, the text of the content blocks). InnoDB ignores words shorter than 3 characters and its stopwords by default (`innodb_ft_min_token_size`).
- PostgreSQL search (`tsvector`) also covers title, excerpt and body text: the function `mayo_blocks_text()` (pg migration 0005) reads the text of the content blocks, title ranked highest.
- MySQL commits schema changes immediately, so a failed migration (Mayo's or yours from `migrations/`) is not fully rolled back; restore from a database backup if that happens.
- Write your own `migrations/*.sql` for the engine you use; a file may contain several statements.

**Backups.** Tools → Backups, `POST /api/v1/tools/backups`, `mayo backup` (or `backup:create`), `backup:list [--json]`, `backup:restore <file> [--yes]`, `db:rollback [--yes]` (undoes the newest database update, only if it has a `.down.sql`; a backup is taken first) and the daily scheduler all make a full backup in `data/backups`: on SQLite a copy of the database file (`*.db`); on PostgreSQL and MySQL a logical backup (`*.json.gz`): every core table, `mayo_models`, `mayo_model_changes`, `mayo_routes` and every `m_*` model and join table, read in one read-only REPEATABLE READ transaction, gzip'd lines of JSON written and restored in batches of 500 rows, so a large site is not held in memory: a header (`format`, `formatVersion` 2, `dialect`, `schemaVersion` = Mayo migrations applied, `createdAt`), the rows, then a last line with the row count per table and the `sha256` of everything before it (backups in the older single-document format still restore). Restoring a `.json.gz` (any engine, also into a different engine than it came from) checks the checksum and counts, refuses a backup from a newer Mayo, takes a `pre-restore-*` safety backup, then replaces all of that data: core tables row by row through Drizzle, model tables re-created from the backup's own model definitions (so a field removed since comes back), and checks the row counts. On SQLite and PostgreSQL this is one transaction, so a failed restore changes nothing; MySQL commits schema changes on its own, so a restore that fails half-way says so and names the safety backup to restore. A `.db` backup can only be restored on a SQLite site. Not included: tables your own `migrations/*.sql` created (back them up with your database's tools), uploads (`uploads/`) and `.env`. The whole backup is held in memory while it is written or restored.

Testing on every engine: `npm test` runs the whole suite on SQLite; `npm run test:postgres` and `npm run test:mysql` run the same suite on PostgreSQL and on MySQL / MariaDB. Set `DATABASE_URL` to the server (defaults: the CI services, `postgres://mayo:mayo_test_password@127.0.0.1:5432/mayo_test` and `mysql://root:mayo_root_password@127.0.0.1:3306/mayo_test`; `mariadb://` works too). Its user needs CREATE DATABASE and DROP DATABASE: `tests/setup/server-database.ts` gives every test file, and every `createApp()` on a new site folder, its own empty `fs_*` database next to `DATABASE_URL`'s and drops them afterwards. Tests of SQLite-only internals (FTS5 rows, SQLite file backups) use `itSqliteOnly` / `describeSqliteOnly` from `tests/helpers/dialect.ts` with a one-line reason; for raw SQL in tests use `rawQuery()` from the same file, which works on all three engines. CI runs the full suite on PostgreSQL 16, MySQL 8.0 and MariaDB 11.4.

## 4. Models (Model Builder)

A model is a real table (`m_<slug>`) with typed columns, made in **Admin → Models** (`/admin/models`, needs `schema:manage`), by `POST /api/v1/schema/models`, or by `mayo make:model <slug> --table`. Records are edited under **Data → <Model>** in the admin sidebar (`/admin/data/<slug>`), through `/api/v1/models/<slug>` (extension-api.md §3.1), and read by themes and controllers.

**Source of truth: the database.** Definitions are stored as JSON in `mayo_models`. `models/mayo-models.d.ts` (from `mayo generate:types`) is generated output: an interface per model plus `MayoModels`.

**Models in files (code-owned).** Each `models/<name>.ts` (or `.js`/`.mjs`) default-exports a definition, the same shape the admin and `POST /api/v1/schema/models` take:

```ts
// models/product.ts (mayo make:model Product --file writes a starter)
import { defineModel } from 'mayocms';

export default defineModel({
  slug: 'product',
  label: 'Products',
  publicRead: true,
  fields: [
    { name: 'name', label: 'Name', type: 'text', required: true },
    { name: 'price', label: 'Price', type: 'decimal' },
    { name: 'category', label: 'Category', type: 'belongsTo', target: 'category' },
  ],
});
```

At startup (on an installed site) Mayo applies the files through the normal Model Builder path: same validation, DDL, audit row (`applied_by` = `models/`) and permissions. Unchanged files do nothing. Fields are matched to the stored ones by `name` (give a field an `id` to keep its identity across a rename). Changes that can lose data (a field removed or renamed, a model file deleted) are **not** applied automatically: startup logs a warning naming the file and the impact, and the change waits for `mayo models:sync --confirm`, which takes a backup first like the admin. File models are read-only in **Admin → Models** (shown with "Defined in models/…"), and `PUT`/`DELETE /api/v1/schema/models/<slug>` answer 409 `CODE_OWNED`; their records are edited as usual. A file cannot take over a model that was made in the admin. Relations between file models are created in dependency order; two new file models that point at each other cannot be created in one go (add one of the relations in a second step). A model file added while the site is not yet installed is applied on the next start.

| Field type | Column | Value |
|---|---|---|
| `text`, `slug`, `email`, `url`, `select`, `media`, `datetime`, `date` | TEXT (MySQL: VARCHAR(255) when unique or indexed) | string (`datetime` stored as ISO UTC; `date` a real calendar date `YYYY-MM-DD`; `url` http/https only; `media` an id or URL) |
| `multiselect` (`options`) | TEXT (JSON array) | array of option values, at most 50, duplicates dropped; not filterable or sortable |
| `richtext` | TEXT | HTML, sanitised on save |
| `number` | REAL / DOUBLE PRECISION / DOUBLE | number |
| `decimal` | NUMERIC (MySQL: DECIMAL(38,10)) | string, e.g. `"49.90"` (SQLite keeps it as a float; MySQL drops trailing zeros: `"49.9"`) |
| `boolean` | INTEGER / BOOLEAN | boolean |
| `json` | TEXT | any JSON |
| `belongsTo` (`target`) | TEXT (MySQL: VARCHAR(255)) foreign key to `m_<target>.id`, `ON DELETE SET NULL` | id |
| `manyToMany` (`target`) | join table `m_<slug>__<field>` (cascade on both sides) | array of ids |

hasMany is the inverse side of `belongsTo`: `GET /api/v1/models/<target>/<id>?include=related` and `getModelRecord()` return the ids of records pointing at it.

**Validation** (server side, always): `required`; `min`/`max` (length for text types, value for number/decimal); `pattern` (regular expression, text types); `unique` (unique index, plus a 409 with the field name); select/multiselect options; relation targets must exist; unknown keys are rejected. A field may carry `default` (scalar fields only, checked against the field when the model is saved; a new record that leaves the field out gets it, and it satisfies `required`), `help` (shown in the admin record form) and `index: true` (a plain non-unique index, created/dropped/renamed with the field; not with `unique`, `json`, `richtext`, `multiselect`, relations or computed fields).

**Names.** Model slugs cannot be WordPress REST names (`posts`, `pages`, `media`, `users`, `categories`, `tags`, `comments`, `types`, `settings`, `search`, `menus`, …): 400 when creating or renaming. Model and field names: lowercase letter first, then lowercase letters, digits and single underscores, at most 24 characters, not a reserved SQL word or `id`/`created_at`/`updated_at`. They are the only identifiers that reach generated SQL; values are always parameters.

**Changing a model.** `PUT /api/v1/schema/models/<slug>` takes the full definition. Fields keep their `id`: the same id with a new name is a rename, a missing id is a removal, a field without id is new. Type and relation target cannot change (remove and re-add). Renaming or removing a field, renaming a model (`slug`) and deleting a model (`DELETE …?confirm=true`) answer **409 `CONFIRMATION_REQUIRED`** with `details.impact: [{ description, rowsAffected }]` until the request repeats with `confirm: true`; then a full backup is taken first (`data/backups`, listed in Tools → Backups: the SQLite file, or a logical `.json.gz` on PostgreSQL and MySQL, see Backups above), and the DDL runs in one transaction with the definition update, so a refused statement changes nothing. Making a field unique is checked for duplicate values before any DDL runs. **MySQL** commits each DDL statement on its own: there the DDL runs first and the definition is saved only after all of it succeeded; if a statement fails half-way (for example a value longer than 255 characters when a text field becomes unique), the error (`SCHEMA_CHANGE_FAILED`, `details.appliedStatements`) lists what was already applied, the stored definition is unchanged, and you restore from the backup or fix the table by hand. A model that other models point at cannot be deleted. Renaming a model moves its permissions and updates other models' relations.

**Audit.** Every generated change is stored in `mayo_model_changes` with its statements, SHA-256, backup file and user: `GET /api/v1/schema/models/<slug>/changes`. Both tables are created on first use; no core migration is involved.

**Permissions.** Each model adds `model:<slug>:read|create|update|delete|publish` to the roles editor (Users → Roles). read/create/update/delete go to super-admin and admin, publish to super-admin, admin and editor (an editor also needs read and update on the model to use it). Models made before `publish` existed get it (with the same default roles) on the next start. **Public read** (per model, off by default) lets anyone read through REST, `getModelRecords`/`getModelRecord` and `ctx.models`.

**Owner-only models** (`ownerOnly: true`, "Each person sees only their own records" in Admin → Models) get a built-in `owner_id`. Someone without `model:<slug>:all` sees, changes, deletes and links to only the records they created, through REST, the WordPress API, the theme API, `ctx.models` in controllers and no-code routes; another person's record is "not found". `all` goes to super-admin and admin. Records that existed before the option was switched on have no owner. It cannot be combined with public read. A plugin's own `ctx.models` is not limited (it is the plugin's table): filter by `owner_id` when you show records to a visitor; records it creates during a request belong to that visitor.

**Record events:** `record_created`, `record_updated` and `record_deleted` fire for every model with `{ model, id, ownerId }` (ids only), for plugins (`hooks:record_created`, …) and webhooks. A plugin's own write inside such a handler does not fire them again.

**Writing from controllers:** `ctx.models.create(model, data)`, `.update(model, id, data)` and `.delete(model, id)` use the signed-in user's permissions; a refusal throws an error with `httpStatus` 403.

**Publishable models** (`publishable: true`, the "Drafts first" box in Admin → Models) get a built-in `status` column, `draft` (default) or `published`. Only users with `model:<slug>:publish` may create a record as published or change a status to or from `published` (403 otherwise); everyone who may write can still edit the other fields. Readers without `model:<slug>:update` (visitors on public-read models, read-only roles) see published records only, on every read surface: `/api/v1/models/<slug>` (list and single, 404 for a draft), `/wp-json/wp/v2/<slug>`, `getModelRecords`/`getModelRecord`, `ctx.models` and no-code list/show routes. `status` can be filtered and sorted (`?status=draft`, `sort=status`). No-code create/update routes need the visitor's own publish permission to publish. Turning publishable on adds the column and marks existing records `published` (they stay visible); turning it off drops the column (confirmation and backup first). A publishable model cannot have its own field called `status`. Models that are not publishable behave as before.

**Computed fields** (`type: 'computed'`, `expression`) are worked out when a record is read and never stored (no column, no DDL) or written: create/update with a computed field answers 400 naming it. They appear on every read surface (REST, WP endpoints, theme API, `ctx.models`, no-code routes, the admin list and a read-only box in the admin form) and in `generate:types` as `readonly` with the inferred type.

```ts
{ name: 'total', label: 'Total', type: 'computed', expression: 'round(price * qty * 1.2, 2)' },
{ name: 'title', label: 'Title', type: 'computed', expression: "concat(upper(name), qty > 10 ? ' (bulk)' : '')" },
```

The expression language is parsed and evaluated by Mayo itself (no `eval`, `Function` or `vm`): numbers, `'text'` / `"text"`, `true`/`false`/`null`, the record's own field names (plus `id`, `created_at`, `updated_at` and, on publishable models, `status`), `+ - * / %`, `== != < <= > >=`, `&& || !`, `cond ? a : b`, parentheses and the functions `concat`, `upper`, `lower`, `round(n, digits?)`, `min`, `max`, `len`, `coalesce`, `if(cond, a, b)`. `+` adds numbers or joins two texts (mixing them is an error; use `concat`). There is no property access, indexing or other call. `decimal` values count as numbers; `json` and `manyToMany` fields cannot be used. Computed fields may use other computed fields (evaluated in dependency order). Saving a model checks every expression: syntax, unknown fields, cycles between computed fields and type errors are a 400 with the field name. Limits: 500 characters, 32 levels of nesting, 10,000 evaluation steps, 100,000 characters of text. At runtime a null operand, division by zero or a value outside these limits gives `null`. Computed fields cannot be filtered or sorted on (400): their values exist only after the rows are loaded. In no-code routes a computed field that reads a members-only field is hidden with it.

```ts
// controllers/ShopController.ts
export default class ShopController {
  async index(ctx) {
    const products = await ctx.models.list('product', { filters: { 'price.lte': '50' }, sort: 'name', limit: 12 });
    ctx.render('shop/index', { count: products.length });
  }
}
```

**WordPress-style endpoints.** `GET /wp-json/wp/v2/<slug>` and `/wp-json/wp/v2/<slug>/<id-or-slug>` serve a model's records in WordPress shape (extension-api.md §3.2) for models with public read, or for callers with `model:<slug>:read`.


## 5. No-code routes (Admin → Routes)

Admin → **Routes** (`/admin/routes`, needs `settings:manage`) adds public pages and small APIs without code. Code: `services/routes/no-code-routes.ts` (storage, validation, compiler), `routes/no-code-routes.ts` (admin API `/api/v1/routes`), `admin/views/RoutesView.tsx`.

A route is a **path** (`/shop`, `/products/:slug`, `/feeds/featured`; lowercase letters, digits, `-`, `_`, `.` and `:param` segments, at most 10), an **action**, an optional **view** and **rules**:

| Action | Method | Does |
|---|---|---|
| `list` | GET | Lists a model's records. `?page`, `?limit` (up to the route's page size), `?search`, `?sort`, filters `?field=value` / `?field.op=value` as in the models REST API; default sort per route |
| `show` | GET | One record by the last `:param`, matched on id or the model's slug field. Not found → the theme's 404 |
| `page` | GET | An existing page (or post) by slug, members-only posts stay locked for visitors |
| `redirect` | GET | 301/302 to a site path or http(s) URL (same checks as Redirects) |
| `create` | GET shows a generated form, POST saves | Creates a record. Validated by the model's zod schema; only the ticked fields may be sent. Form posts redirect (303) to the route's target or back with a thank-you; errors re-show the form (400). JSON bodies get JSON answers |
| `json` | GET | JSON for a model: list without a `:param`, one record with one. Same shape as `/api/v1/models` |
| `update` | PUT or PATCH (both answer) | Partial update of the record named by the last `:param` (id or slug). JSON body, zod-validated, only the ticked fields; JSON answer |
| `delete` | DELETE | Deletes the record named by the last `:param`; JSON answer |
| `plugin` | GET or POST | Runs a plugin's `ctx.routes.action` (extension-api §1.8), value `<plugin>/<action>` |

**Data access.** A route publishes data on purpose, so it does not need the model's public read. To stop a `settings:manage` user from publishing data they cannot see or change, saving a model route needs `model:<slug>:read` (`create`, `update` or `delete` for those actions). `update` and `delete` routes must also have a signed-in or role rule.

**Look.** HTML answers (lists, records, pages, forms, plugin actions, and the sign-in and no-access notes) are drawn inside the active theme's page template, with the site's header, menus and footer. The theme prints the title, so a first `<h1>` with the same text is left out of the view. When the theme cannot answer, Mayo sends a plain page.

**Views.** Without a view, a template is generated from the model's fields (the editor shows it; copy it to `views/<name>.html` to customise). With a view, it is rendered with the same `{{token}}` renderer as developer views (§2), with these limits: `{{field}}` is escaped; `{{{field}}}` prints raw **only for rich-text fields** (sanitised again on output), anything else is escaped. For `list`, the view is the template of **one record** (with `{{_url}}`, the link to the model's `show` route if there is one); Mayo wraps the items with the title and pagination. For `create`, the view gets `{{{form}}}`.

**Rules.**

| Rule | Effect |
|---|---|
| Signed-in only | 401 page/JSON for visitors |
| Send to login | 302 to `/login?next=…` for visitors |
| Roles | 403 unless the user's role is listed (super-admin always passes) |
| Members-only fields | Removed from HTML and JSON for visitors (a note links to sign in); visitors cannot filter, sort or search on them. "Members" are signed-in users, as for members-only posts |
| Rate limit | Requests per minute per IP (`createRateLimiter`, shared between servers with `MAYO_SHARED_STATE=db`) |
| Cache TTL | `Cache-Control: public, max-age=N` only when the answer cannot depend on the user: never with login/role/members-only rules, for `page`/`create`, or for signed-in requests (those get `private, no-store`) |
| CORS (JSON only) | Exact origins (`https://partner.example`); no `*`, no credentials. Simple GET requests only |
| Redirect if | Ordered conditions, checked before everything else; the first match redirects (302 or 301) to a site path or http(s) URL: visitor signed in, not signed in, role in a list, or a query parameter equal to a value. Conditions on the user make the page `private, no-store` |
| Custom headers | `Name: value`; names `[A-Za-z0-9-]`, no control characters in values; security and managed headers (CSP, HSTS, `X-Frame-Options`, `Set-Cookie`, `Cache-Control`, `Content-Type`, `Location`, `Access-Control-*`, `Cross-Origin-*`, …) are refused |

Every write (form posts, `update`, `delete`, POST plugin actions) needs an `Origin` (or `Referer`) from this host even without a session, and a cross-site `Sec-Fetch-Site` is refused.

**Custom code.** Each route has a button that downloads a plugin skeleton for it (`/api/v1/routes/:id/plugin.zip`): a sandboxed plugin with only the `routes:action` permission and one handler. Upload and approve it in Admin → Plugins, then set the route's action to "Plugin action" → `<slug>/handle`. There is no inline code.

**Where they run.** After Mayo's own routes, the security middleware, redirects and developer routes from `routes.ts` (those win), before the theme. A route never answers for reserved paths (`/api`, `/admin`, `/setup`, `/wp-json`, `/uploads`, …), even through a leading `:param`. Literal segments are tried before params (`/products/featured` before `/products/:slug`).

**Saved as data, live at once.** Definitions are JSON in `mayo_routes` (created on first use, no core migration). Saving rebuilds the router on the next request, no restart. With `MAYO_SHARED_STATE=db` a version counter makes the other servers rebuild within 2 seconds. Saving is refused (400/409) for invalid or reserved paths, `.`/`..` segments, a duplicate of another route (same method and path shape, param names ignored), a path a `routes.ts` route already answers, unknown models, fields, roles or views, and unsafe headers or CORS origins.

Not yet: loops in views (list views are per-record templates); conditions beyond signed-in, role and query parameter.

## One installation per customer

Mayo has no shared-database multi-tenancy: one installation serves one organisation, with its own site folder and database. For SaaS, run one installation per customer (they are one Node.js process each). Inside an installation, roles and owner-only models separate what people can see.

