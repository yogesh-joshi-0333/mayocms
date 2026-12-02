# Mayo Developer Guide: site config, MVC folders, CLI

**Status:** pre-release (v0.1). Code: `config/site-config.ts`, `site-app.ts`, `cli.ts`, `services/db/db-switch.ts`, `services/db/site-migrations.ts`. If code and doc disagree, the code wins and this file must be fixed in the same PR.

All files below live in the **site folder** (`MAYO_SITE_DIR`; an installed site's own folder; `<repo>/site/` when running from the repo). Each code file can be `.ts`, `.js` or `.mjs`. `.ts` needs no build step: Node 26 strips the types. Only use TypeScript syntax that can simply be erased: no `enum`, no `namespace`, no constructor parameter properties (`constructor(private x)`). Site code is loaded once at startup; **restart Mayo after changing it**.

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
  models/              # your own data-access modules; Mayo does not load this folder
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
- Paths under Mayo's own prefixes are refused at startup: `/admin`, `/api`, `/setup`, `/wp-json`, `/uploads`, `/_astro`, `/theme-assets`, `/__mayo`, `/robots.txt`, `/sitemap.xml`. A broad pattern such as `/:slug` never answers for them either.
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
| `viewer` | pass to `theme.*` calls so members-only posts unlock for signed-in users |
| `theme` | the theme data API (`getSite`, `getMenu`, `getPosts`, `getPost`, `search`, `getComments`, …; see extension-api.md §2.4) |
| `json(data, status?)`, `html(body, status?)`, `redirect(url, status?)` | responses |
| `render(view, data?, status?)` | renders `views/<view>.html` |

Returning a string sends HTML; returning any other value sends JSON. Pages for signed-in users get `Cache-Control: private, no-store`.

### Views

Plain HTML files in `views/`, same `{{token}}` placeholders as HTML-template themes, plus:

- `{{post.title}}`: dotted paths (own properties only); values are **HTML-escaped**.
- `{{{post.html}}}`: inserted as-is. Only for trusted HTML (`ThemePost.html` is already sanitized).
- Missing values render as empty. No loops, conditions or partials: build lists in the controller.
- Inline `<script>` is blocked by the CSP (`script-src 'self'`); serve scripts as files.

## 3. CLI

Run with `npx mayo <command>` in an installed site, or `npm run cli -- <command>` in the repo.

| Command | |
|---|---|
| `make:controller <Name> [--force]` | `controllers/<Name>.ts` (PascalCase) |
| `make:middleware <name> [--force]` | `middleware/<name>.ts` (letters and numbers) |
| `make:view <path> [--force]` | `views/<path>.html`, e.g. `product/show` |
| `make:migration <name>` | `migrations/<YYYYMMDDHHMMSS>_<name>.sql` (snake_case) |
| `db:migrate` (or `migrate`) | Mayo's migrations, then pending `migrations/*.sql` in name order, each once in a transaction, recorded in `mayo_site_migrations` |
| `db:switch --to postgres\|mysql --url <url> [--force]` | copy all data to PostgreSQL or MySQL / MariaDB, then point `.env` at it |
| `db:switch --to sqlite [--path <file>] [--force]` | copy all data to SQLite (default `data/mayo.db`), then point `.env` at it |

Generators never overwrite without `--force` and only accept names that stay inside their folder. `make:model`, `make:theme` and `make:plugin` are unchanged.

**`db:switch`** migrates the target, copies every Mayo table through the Drizzle schemas of both engines, checks the row count of every table and (SQLite) the foreign keys, rebuilds the SQLite search index, and only then rewrites `DATABASE_CLIENT` / `DATABASE_URL` / `DATABASE_PATH` in `.env`. It refuses a target that already has Mayo data unless `--force` (which empties the target first). Stop Mayo before switching and restart it afterwards. The old database is left untouched as a fallback. Not copied: your own tables from `migrations/` (run `mayo db:migrate` on the new database to recreate them) and uploads (they stay in `uploads/`). PostgreSQL and MySQL are still experimental.

## Databases

SQLite is the default. PostgreSQL (`DATABASE_CLIENT=postgres`, `DATABASE_URL=postgres://user:pass@host:5432/db`) and MySQL 8.0+ / MariaDB 10.6+ (`DATABASE_CLIENT=mysql`, `DATABASE_URL=mysql://user:pass@host:3306/db`, `mariadb://` also works) are experimental. The setup wizard offers them when `MAYO_EXPERIMENTAL_POSTGRES=1` / `MAYO_EXPERIMENTAL_MYSQL=1` is set; `mayo start` runs the right migrations (`pg-migrations/` or `mysql-migrations/`) on startup. Backups, restore and the raw database tools still need SQLite.

MySQL / MariaDB notes:

- Create the database first, with `utf8mb4` (`CREATE DATABASE mayo CHARACTER SET utf8mb4`). Mayo's tables are created as InnoDB `utf8mb4` and need no other server settings.
- Text comparisons use the server's default case-insensitive collation: usernames, emails and slugs that differ only in case (or accents) count as duplicates, and `db:switch` from SQLite fails on such rows. Slugs, keys and other indexed columns are limited to 255 characters (redirect paths 768).
- Search uses a FULLTEXT index on post title and excerpt (natural language mode). InnoDB ignores words shorter than 3 characters and its stopwords by default (`innodb_ft_min_token_size`).
- MySQL commits schema changes immediately, so a failed migration (Mayo's or yours from `migrations/`) is not fully rolled back; restore from a database backup if that happens.
- Write your own `migrations/*.sql` for the engine you use; a file may contain several statements.
