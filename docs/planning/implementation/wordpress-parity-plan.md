> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# WordPress parity and the plugin platform: research and plan

**Status:** plan, 2026-12-04. Nothing in this document is built yet unless it says so.
**Owner request:** "WordPress plugins can create admin menus, sub-menus, pages, custom post types and much more. Make our plugins able to do the same, give plugins their own hooks, filters and actions like WordPress, plan useful plugins (membership, WooCommerce-like shop, LMS), and plan how we bring WordPress plugins to Mayo."
**Read first:** `AGENTS.md`, `docs/extension-api.md` (the current plugin contract), `docs/planning/implementation/ai-native-framework-plan.md`.

This document has five parts:

1. [What WordPress gives plugins, and what Mayo has today](#1-what-wordpress-gives-plugins-and-what-mayo-has-today) (the gap)
2. [How we bring WordPress plugins to Mayo](#2-how-we-bring-wordpress-plugins-to-mayo) (licence and the "PHP to JavaScript" question)
3. [The design: Plugin Platform v2](#3-the-design-plugin-platform-v2) (admin menus, pages, post types, hooks, …, kept safe)
4. [Three flagship plugins](#4-three-flagship-plugins-membership-shop-lms) (Membership, Shop, LMS)
5. [Phases, tasks and acceptance criteria](#5-phases-tasks-and-acceptance-criteria)

---

## 1. What WordPress gives plugins, and what Mayo has today

WordPress is popular with developers because a plugin can change almost everything. WordPress core fires **more than 2,000 hooks** (actions and filters), and plugins add their own. Everything below is the public, documented WordPress plugin API (developer.wordpress.org/plugins and /reference).

### 1.1 Capability map

| # | WordPress capability | WordPress API (examples) | Mayo today | Gap |
|---|---|---|---|---|
| 1 | Actions and filters | `add_action`, `add_filter`, `do_action`, `apply_filters`, `remove_action`, priority, accepted args | 11 fixed actions, 5 fixed filters (`the_title`, `the_content`, `the_excerpt`, `wp_head`, `wp_footer`); no priority, no removal | **Large** |
| 2 | Plugin-defined hooks | Any plugin calls `do_action('myplugin_x')`; others listen | None | **Large** |
| 3 | Admin menus and sub-menus | `add_menu_page`, `add_submenu_page`, `add_options_page`, icons, positions, capability per item | None (plugins only get one settings form under Plugins) | **Large** |
| 4 | Admin pages | Any HTML page in the admin | Declarative settings form only | **Large** |
| 5 | Settings API | `register_setting`, `add_settings_section/field`, sanitize callbacks | Settings form (text, textarea, number, boolean, select) | Medium |
| 6 | Custom post types | `register_post_type` (labels, supports, archive, menu icon, capabilities, REST) | Core has post types (admin + CLI); **plugins cannot register them** | **Large** |
| 7 | Custom taxonomies | `register_taxonomy` | Core has categories/tags; plugins cannot add taxonomies | Large |
| 8 | Custom fields / meta | `register_meta`, `add_meta_box`, post/user/term meta | Core custom fields; plugins cannot add fields or meta boxes | Large |
| 9 | Custom data tables | `dbDelta` on activation | **Model Builder** has real tables; plugins cannot declare models | Medium (we are close) |
| 10 | Shortcodes | `add_shortcode('x', fn)` → `[x]` in content | None | Medium |
| 11 | Editor blocks | `register_block_type` (Gutenberg) | Fixed TipTap blocks; visual editor widgets are core-only | Large |
| 12 | Widgets / dashboard widgets | `register_widget`, `wp_add_dashboard_widget` | None (Theme Builder covers site areas) | Medium |
| 13 | REST endpoints | `register_rest_route` | ✅ `ctx.createRouter()` under `/api/v1/<slug>` | Small |
| 14 | Front-end pages / rewrite rules | `add_rewrite_rule`, template redirects, `template_include` | ✅ No-code route **actions** (`routes:action`); plugins cannot add their own public URLs directly | Medium |
| 15 | Scheduled tasks (cron) | `wp_schedule_event`, custom intervals | Core background jobs exist; plugins cannot schedule | Medium |
| 16 | Roles and capabilities | `add_role`, `add_cap`, `current_user_can` | Core roles editor; plugins cannot add roles or capabilities | Large (needed by Membership/LMS) |
| 17 | Users and user meta | `get_user_meta`, `update_user_meta`, registration hooks | `users:read` only | Large |
| 18 | Email | `wp_mail`, filters on mail | Core email service; plugins cannot send | Medium |
| 19 | Options and transients | `get_option`, `set_transient` (expiring cache) | ✅ own options + storage; no expiry | Small |
| 20 | Activation / deactivation / uninstall | `register_activation_hook`, `uninstall.php` | Activation = register(); no uninstall clean-up | Medium |
| 21 | Admin notices | `admin_notices` | None | Small |
| 22 | Assets on the public site | `wp_enqueue_script/style` | Slots allow only safe HTML; no scripts or styles | Medium (CSP rules apply) |
| 23 | AJAX / forms from the site | `admin-ajax.php`, nonces | REST + forms + no-code routes | Small |
| 24 | i18n | `__()`, text domains | None for plugins | Medium |
| 25 | CLI commands | `WP_CLI::add_command` | None for plugins | Small |
| 26 | Payments | (none in core; WooCommerce/plugins) | None | Large (needed by Shop/Membership) |

### 1.2 What Mayo already does better than WordPress (keep it)

- **Plugins cannot harm the site.** WordPress plugins run as PHP with full access to files, the database and the network: one bad plugin takes the whole site. Mayo plugins run in a separate, locked-down Node process with only the permissions an admin approved (see `SECURITY.md`). Every gap above must be closed **without** giving that up.
- **No inline scripts** (CSP `script-src 'self'`), output sanitised, signed marketplace packages, AI policy and audit log, typed contract (`mayocms/plugin`).

So the rule for this plan: **WordPress-level power, Mayo-level safety.** Plugins *describe* what they need (menus, pages, post types, models, roles, blocks); Mayo builds it, shows it, checks it and asks the admin for consent.

---

## 2. How we bring WordPress plugins to Mayo

The owner's idea: "download the most popular WordPress plugins and convert their PHP into JavaScript, so developers know the concepts."

### 2.1 The licence problem (must read)

- WordPress plugins are licensed **GPL-2.0-or-later** (the wordpress.org directory requires it). Translating GPL code into another language is a **derivative work**: the result must also be GPL.
- Mayo is **MIT**, and the business sells marketplace items under a commercial licence. GPL code inside them would force GPL on Mayo plugins and break the business model (anyone could redistribute paid plugins for free, legally).
- Plugin **names and logos are trademarks** (WooCommerce, Yoast, LearnDash, MemberPress, Elementor). We cannot use them for our products.

### 2.2 What we do instead: "clean-room concept ports"

| Allowed and planned | Not allowed |
|---|---|
| Study what a popular plugin **does** (public docs, feature lists, using it as a user) | Copying, translating or "converting" its PHP/JS code, CSS, templates or texts |
| Write a **feature spec** in our own words (this document, per-plugin specs) | Using its name, logo, screenshots or marketing text |
| Implement from the spec, from scratch, in TypeScript on Mayo's APIs | Letting the person who read the source code write our code from memory |
| Use the **same concepts and vocabulary** developers know (actions, filters, "products", "orders", "courses", "membership levels") | Copying its database schema field by field where it is creative work |
| **Import data** from WordPress sites (WXR, WooCommerce CSV/REST export) and offer **API compatibility** where useful (as `/wp-json/wp/v2` already does) | |

Process for every port (written into each task):

1. **Spec author** writes `docs/plugins/<name>/spec.md`: features, user stories, data model, admin screens, public pages, emails, settings. Sources: public docs only.
2. **Implementer** builds from the spec and the Mayo APIs. Ideally a different agent from the spec author.
3. **Review**: no copied code, no foreign names, licences of any dependency checked.

### 2.3 Why this helps developers

Developers coming from WordPress find the same ideas with the same names: `addAction` / `applyFilters`, priorities, admin menus, `registerPostType`, shortcodes, "products", "orders", "courses". The **Mayo ↔ WordPress cheat sheet** (task P0-4) shows each WordPress function next to its Mayo equivalent.

---

## 3. The design: Plugin Platform v2

Principle: **declarative first, code second.** A plugin declares structure in `plugin.json` (menus, pages, post types, models, roles, settings, blocks, shortcodes, schedules). Mayo validates it, shows the admin exactly what the plugin will add, asks for consent, then builds it. Code in `index.cjs` handles behaviour through `ctx`, still in the sandbox.

### 3.1 Hooks v2 (actions, filters, plugin-defined hooks)

```js
// Listen (priority like WordPress: lower runs first, default 10)
ctx.hooks.on('save_post', handler, { priority: 20 });
ctx.filters.on('the_content', (html, ctx) => html, { priority: 5 });

// Plugin-defined hooks: always namespaced with the plugin slug
await ctx.hooks.emit('mayo-shop/order_paid', { orderId });          // do_action
const price = await ctx.filters.apply('mayo-shop/price', price, { productId }); // apply_filters

// Another plugin listens (needs the permission "hooks:mayo-shop/order_paid")
ctx.hooks.on('mayo-shop/order_paid', async ({ orderId }) => { /* grant course access */ });

// Remove (only your own handlers; others cannot unhook you)
ctx.hooks.off('save_post', handler);
```

- **Names:** core hooks stay as today (WordPress names where they exist); plugin hooks are `<plugin-slug>/<name>`. A plugin may only `emit`/`apply` hooks in its own namespace or the core hooks Mayo allows plugins to fire (none at first).
- **Declaring hooks:** `plugin.json` → `"provides": { "actions": ["order_paid"], "filters": ["price"] }`, with a short description and payload shape (JSON Schema). The admin, the docs generator and the AI site context list them.
- **Priority and order:** priority, then activation order. Each handler keeps the 1 s limit; a filter chain has a total budget (e.g. 3 s) after which the last good value is used.
- **Payload safety:** payloads cross the process boundary as JSON (structured clone): no functions, no prototypes. Sizes capped.
- **Core hook coverage:** expand from 11 actions / 5 filters to the **~80 most-used WordPress hooks** that make sense in Mayo (list in [Appendix A](#appendix-a-core-hooks-to-add-first-80)), each with a typed payload in `mayocms/plugin`. Hooks that cannot work the same way (e.g. `admin_enqueue_scripts`) get a documented Mayo alternative.

### 3.2 Admin menus, sub-menus and pages (without running plugin code in the admin)

WordPress plugins print any HTML into the admin. We cannot: plugin code must not run in the admin browser (CSP, and the admin holds the session). Instead plugins **describe** pages and Mayo renders them with its own components:

```json
"admin": {
  "menu": [
    { "id": "shop", "label": "Shop", "icon": "shopping-bag", "position": 30, "capability": "mayo-shop:manage",
      "children": [
        { "id": "orders",   "label": "Orders",   "page": "orders" },
        { "id": "products", "label": "Products", "model": "product" },
        { "id": "coupons",  "label": "Coupons",  "model": "coupon" },
        { "id": "reports",  "label": "Reports",  "page": "reports" },
        { "id": "settings", "label": "Settings", "settings": true }
      ] }
  ],
  "pages": {
    "orders":  { "title": "Orders", "components": [
      { "type": "stats",  "source": "rest:/stats/orders" },
      { "type": "table",  "model": "order", "columns": ["number", "customer", "total", "status", "created_at"],
        "filters": ["status"], "rowActions": ["view", "refund"] } ] },
    "reports": { "title": "Reports", "components": [
      { "type": "chart", "source": "rest:/reports/sales", "kind": "line" } ] }
  }
}
```

- **Menu items** appear in the admin sidebar (top level or under an existing core section), with an icon from Mayo's icon set, a position and a capability.
- **Page components** (rendered by Mayo, data from the plugin's own REST routes or models): `table` (list, search, filters, pagination, row and bulk actions), `form` (fields like the settings form, plus relations, media, repeaters, validation), `stats` (number tiles), `chart`, `markdown` (help text), `tabs`, `detail` (one record, with action buttons), `notice`. Actions call the plugin's REST routes; Mayo shows results and errors in its own dialogs.
- **Model shortcut:** `"model": "product"` gives a full list/create/edit screen for a plugin model (Model Builder already does this for core models).
- **Escape hatch (later, opt-in):** a sandboxed `<iframe sandbox>` page served from a separate origin for truly custom UIs; only for signed marketplace plugins.

### 3.3 Content: post types, taxonomies, fields, meta boxes

```json
"content": {
  "postTypes": [
    { "slug": "course", "singular": "Course", "plural": "Courses", "icon": "graduation-cap",
      "supports": ["title", "editor", "excerpt", "featured_image"], "hasArchive": true,
      "rewrite": "courses", "fields": [ { "name": "level", "type": "select", "options": ["Beginner", "Advanced"] } ] }
  ],
  "taxonomies": [ { "slug": "course_topic", "label": "Topics", "postTypes": ["course"], "hierarchical": true } ],
  "metaBoxes": [ { "id": "price", "title": "Price", "postTypes": ["course"], "fields": [ { "name": "price", "type": "decimal" } ] } ]
}
```

- Built through the existing post-type, custom-field and taxonomy services, so they appear in the admin, the REST and WordPress APIs, the theme API and the visual editor like core types.
- **Ownership:** created items are tagged with the plugin slug. Deactivating keeps the content (like WordPress); **uninstall** asks the admin whether to delete it (backup first).
- Permission: `content:types`, `content:taxonomies`, `content:fields` (shown in the consent screen with the exact list).

### 3.4 Data: plugin models (custom tables)

`"models": [...]` uses the **Model Builder** format (`defineModel`): real tables `m_<plugin>_<model>`, relations, validation, REST, permissions. Changes between plugin versions go through Model Builder's safe change rules (destructive changes need confirmation and a backup). Plugin code reads and writes its own models through `ctx.models` (permission `models:own`); reading other plugins' or core models needs explicit permissions.

### 3.5 Users, roles and capabilities

- `"roles"`: new roles (e.g. *Student*, *Instructor*, *Shop manager*) and new capabilities (`mayo-shop:manage`), added to the roles editor; the admin can edit them like any role.
- `ctx.users`: read users (no secrets), **user meta** in the plugin's namespace (`users:meta`), assign/remove a plugin-defined role or capability (`users:roles`, never core admin roles).
- `ctx.auth.can(userId, capability)` for plugin routes.

### 3.6 Site output: shortcodes, blocks, widgets, public pages, assets

- **Shortcodes:** `ctx.shortcodes.add('course_list', (attrs) => html)` → `[course_list topic="design"]` in posts; output sanitised like slots.
- **Editor and visual-editor blocks:** declared in `plugin.json` (`"blocks"`: name, icon, attributes schema, preview); rendered server-side by the plugin (`ctx.blocks.render('course-card', fn)`), sanitised. They appear in the post editor and in the visual editor's element panel.
- **Public pages:** `"routes"` in `plugin.json` (e.g. `/cart`, `/checkout`, `/my-account`, `/courses/:slug/learn`), handled by the plugin (`routes:action` generalised), rendered inside the active theme's layout (header/footer), with forms posting back. Reserved paths stay protected.
- **Assets:** plugins may ship **static** CSS and JS files from their folder (served from `/plugin-assets/<slug>/`, so `script-src 'self'` still holds), declared in `plugin.json`, scanned by the security scanner, and only on the plugin's own pages/blocks. No inline scripts.

### 3.7 Behaviour: schedules, email, payments, notices, CLI, i18n

- **Schedules (cron):** `"schedules": [{ "name": "renewals", "every": "1h" }]` + `ctx.schedules.on('renewals', fn)`; runs on Mayo's job queue (retries, logs in Tools → Jobs).
- **Email:** `ctx.email.send({ to, subject, text, html })` with permission `email:send`, rate-limited, through Mayo's mail settings; templates overridable by themes.
- **Payments (core service):** a provider-neutral payments API in core (`services/payments`): checkout sessions, webhooks verified by signature, refunds, subscriptions. Providers as plugins (`mayo-pay-stripe`, `mayo-pay-razorpay`, `mayo-pay-paypal`) with `http:fetch:<provider host>`. Card data never touches Mayo (hosted checkout pages).
- **Admin notices:** `ctx.admin.notice({ level, text, until })`.
- **CLI:** `"commands"` in `plugin.json` → `mayo <plugin>:<command>`.
- **i18n:** `ctx.i18n.t(key)` with `locales/<lang>.json` in the plugin.
- **Lifecycle:** `register` (every start), `onActivate`, `onDeactivate`, `onUninstall(options)` (clean-up), `onUpgrade(from, to)`.

### 3.8 Security rules for all of the above

1. Every new capability is a **permission** in `plugin.json`, shown in the consent screen in plain words ("adds 2 menu items, 1 post type *Course*, 1 role *Student*; can send emails").
2. Changing permissions in an update needs **new consent** (as today).
3. Plugin code still never runs in the admin browser or in the main process.
4. All plugin HTML is sanitised; plugin JS/CSS only as static files from its own folder, scanned.
5. Plugin data lives in namespaced tables, options and meta; a plugin cannot read another plugin's data without a permission.
6. Marketplace plugins are **reviewed and signed** (F24 decision, `docs/marketplace-review.md`).

---

## 4. Three flagship plugins (Membership, Shop, LMS)

These prove Plugin Platform v2 and sell in the marketplace. Each is a **clean-room** design (section 2). Each gets its own spec file before code.

### 4.1 Mayo Members (membership)

**Concept from the market:** membership plugins (MemberPress, Paid Memberships Pro, Restrict Content Pro) sell access levels and protect content.

| Area | Features |
|---|---|
| Levels | Free and paid membership levels; price, billing period (one-time, monthly, yearly), trial, expiry |
| Access rules | Protect posts, pages, categories, post types, files and no-code routes per level; partial content (excerpt + "join to read"); **drip** (unlock N days after joining) |
| Accounts | Sign-up with level choice, login (core), **My account** page: level, renewal date, invoices, cancel, change level |
| Payments | Through the core payments API (Stripe first): subscriptions, renewals, failed-payment retries, coupons |
| Emails | Welcome, payment receipt, renewal reminder, expiring, cancelled (editable templates) |
| Admin | Menu *Members*: Members (table, filters by level/status), Levels, Rules, Coupons, Reports (active members, MRR, churn), Settings |
| Developer | Hooks `mayo-members/joined`, `/renewed`, `/expired`, `/cancelled`; filter `mayo-members/can_access`; REST; shortcode `[members_only level="gold"]…[/members_only]`; block "Join form", "Pricing table" |
| Builds on | Core members-only posts (already in Mayo), roles/capabilities (3.5), user meta, payments, schedules, emails |

### 4.2 Mayo Shop (WooCommerce-like commerce)

**Concept from the market:** a full shop inside the CMS (WooCommerce, Easy Digital Downloads).

| Phase | Features |
|---|---|
| Shop 1: catalogue + digital goods | Products (simple, digital download), categories/tags, images and gallery, price/sale price, SKU, stock; product pages and shop archive (theme templates + visual-editor widgets: product grid, add to cart, price); cart (server-side session, works without JavaScript); checkout via hosted payment page; orders (statuses, notes, refunds); secure download links with expiry; customer accounts; order emails; coupons |
| Shop 2: physical goods | Variations (size/colour), stock per variation, shipping zones and rates, tax rates by country/region, addresses, packing slips, low-stock emails |
| Shop 3: growth | Subscriptions (with Members), reviews and ratings, related/up-sell products, abandoned-cart emails, reports (sales, top products), CSV import/export (WooCommerce CSV format), **WooCommerce REST v3-compatible API** for existing apps and integrations (like `/wp-json/wp/v2` today) |
| Admin | Menu *Shop*: Orders, Products, Coupons, Customers, Reports, Settings (store address, currency, tax, shipping, payments, emails) |
| Developer | Hooks `mayo-shop/order_created`, `/order_paid`, `/order_refunded`, `/stock_low`; filters `mayo-shop/price`, `/cart_totals`, `/shipping_rates`; REST; blocks and widgets |
| Builds on | Plugin models (products, orders, order items, coupons, customers), payments, schedules, emails, public routes (`/cart`, `/checkout`, `/my-account/orders`), Theme Builder widgets |

### 4.3 Mayo LMS (learning management)

**Concept from the market:** online courses (LearnDash, LifterLMS, Tutor LMS).

| Area | Features |
|---|---|
| Content | Courses → sections → lessons (text, video embed, files), quizzes (single/multiple choice, true/false, pass mark, retakes), assignments (upload, graded) |
| Access | Free, paid (via Shop or Members), enrolment by admin; **drip** by date or after previous lesson; prerequisites |
| Learning | "Continue course" page, progress bar, mark complete, quiz results, **certificates** (PDF from a template) |
| Instructors | Instructor role, own courses, student list, grading queue, earnings (with Shop) |
| Students | Student role, *My courses* dashboard, progress, certificates, course reviews |
| Admin | Menu *LMS*: Courses, Lessons, Quizzes, Students, Assignments, Certificates, Reports (enrolments, completion rate), Settings |
| Developer | Hooks `mayo-lms/enrolled`, `/lesson_completed`, `/course_completed`, `/quiz_submitted`; filters `/can_view_lesson`, `/certificate_data`; REST; blocks (course grid, curriculum, progress) |
| Builds on | Plugin post types (`course`, `lesson`), models (enrolments, progress, quiz attempts), roles, user meta, public routes, Members/Shop hooks |

### 4.4 Smaller plugins that prove the platform early

Contact-form add-ons (multi-step, file upload), **Events/Bookings** (post type + calendar + booking form), **Redirect manager** (exists in core), **Cookie consent** (needs static JS asset support), **Analytics** (privacy-friendly, server-side counts), **Backup to cloud** (`http:fetch` to S3-compatible storage), **Slider/Gallery** blocks.

---

## 5. Phases, tasks and acceptance criteria

Each task: its own branch and PR, tests that fail without the change, docs updated (`docs/extension-api.md`, docs site), `[skip ci]` during the day, one CI run at the end (owner preference). IDs continue the master plan (`docs/planning/implementation/framework-master-plan.md`).

### Phase P0: research and contracts (1 week)

| ID | Task | Done when |
|---|---|---|
| P0-1 | Hook inventory: list WordPress core hooks by area (posts, users, comments, media, admin, front end, REST, mail, cron) and mark *add / Mayo alternative / not applicable* | `docs/plugins/hook-inventory.md` with Appendix A expanded. **Done 2026-12-05** |
| P0-2 | Plugin manifest v2 schema (`plugin.json` `"manifestVersion": 2`): admin, content, models, roles, provides, routes, blocks, shortcodes, schedules, commands, assets | zod schema + JSON Schema published; v1 manifests keep working. **Done 2026-12-05** (`docs/plugins/plugin.schema.json`, `npm run plugin:schema`, drift test) |
| P0-3 | Consent screen design: how each declaration is shown to the admin in plain words | Mock in the docs; reviewed. **Done 2026-12-05** as the real approval screen (consent v2, P1-11) |
| P0-4 | WordPress → Mayo cheat sheet (function by function) | Docs site page. **Done 2026-12-05** (`docs/plugins/wordpress-cheat-sheet.md`; to publish on mayo.devyogesh.com) |

### Phase P1: Plugin Platform v2 core (3–4 weeks)

| ID | Task | Done when |
|---|---|---|
| P1-1 | **Hooks v2:** priorities, `off`, plugin-defined namespaced actions/filters (`emit`, `apply`), `provides` declarations, typed payloads, filter time budget | Two test plugins talk through a custom hook; priorities ordered; a plugin cannot emit another plugin's hook. **Done 2026-12-04** (typed payloads and filter time budget beyond the 1 s call limit still open) |
| P1-2 | **Core hooks wave 1:** the ~80 hooks of Appendix A fired from core with typed payloads | Each hook has a test that a plugin receives it. **Actions wave done 2026-12-05** (30 actions incl. existing). Open: Appendix A filters |
| P1-3 | **Admin menus + declarative pages** (`table`, `form`, `stats`, `chart`, `detail`, `markdown`, `tabs`, `notice`) | A test plugin adds a menu with 3 sub-pages that list/create/edit its model and call its REST actions; no plugin code runs in the admin. **Done 2026-12-05:** menus + `markdown`, `notice`, `stats`, `table` (row actions, `search`, `pageSize` paging), `form`, `chart`, `detail`, `tabs`; plugin REST routes got `auth` + `req.user`; model screens via menu `model` links (P1-5). Security: `safePluginFetch` pins resolved IP via `https.request` custom `lookup` to prevent DNS rebinding (webhooks and marketplace downloads still do a separate check before `fetch()`). |
| P1-4 | **Plugin post types, taxonomies, fields, meta boxes** | Plugin `course` type appears in admin, REST, WP API, theme API and visual editor; uninstall asks about content. **Done 2026-12-05.** Open: plugin-taxonomy terms in the post editor, read-only plugin types in Post Types & Fields |
| P1-5 | **Plugin models** (`models:own`, migrations on upgrade, safe changes) | Install → tables exist; upgrade adds a field; destructive change needs confirmation. **Done 2026-12-04** (core: tables, ownership, `ctx.models`, confirmed upgrades with backup). Uninstall asks whether to delete data. Open: reading core models with explicit permissions |
| P1-6 | **Roles, capabilities, user meta** | Plugin role appears in the roles editor; `ctx.auth.can` works; meta namespaced. **Partly done 2026-12-04:** plugin capabilities (`<slug>:<name>`, roles editor, route/menu gating, no takeover). plugin roles (limited to subscriber + own caps), `ctx.users.setRole`, `ctx.auth.can`. Open: user meta |
| P1-7 | **Shortcodes + plugin blocks** (post editor + visual editor) | `[x]` and a block render sanitised output on every theme type. **Partly done 2026-12-05:** shortcodes on every render path + visual-editor Shortcode element. plugin blocks (settings form → shortcode) in the post editor. Open: live block preview in the editor |
| P1-8 | **Plugin public routes** inside the theme layout | `/cart`-style route renders in Default, MAC and a premium theme; reserved paths refused. **Done 2026-12-05** (Default + HTML-template themes tested; Astro/premium routers updated). Open: sitemap/menu picker |
| P1-9 | **Schedules, email, notices, lifecycle hooks, CLI commands, i18n** | Each has a test plugin and a test. **Done 2026-12-05** |
| P1-10 | **Static plugin assets** (`/plugin-assets/<slug>/`, scanned, CSP unchanged) | A plugin page loads its CSS/JS file; inline script still blocked. **Done 2026-12-05 for CSS, images, fonts.** JS deliberately not served (same-origin admin risk); owner to decide on an isolated option |
| P1-11 | **Consent screen v2** listing every declaration | Upgrade with new declarations needs new consent. **Done 2026-12-04** (declarations listed in the approval dialog; re-upload always needs a new approval) |

### Phase P2: payments (2 weeks, needs the owner's provider choice)

| ID | Task | Done when |
|---|---|---|
| P2-1 | Core payments API (checkout session, webhook verification, refunds, subscriptions) | Contract tests with a fake provider |
| P2-2 | Stripe provider plugin (hosted checkout, webhooks) | Test-mode purchase end to end in CI with Stripe's test mode or a mock |
| P2-3 | Marketplace licence keys (paid items become installable) | Buy → key → install; key checked on update |

### Phase P3: flagship plugins (each 3–6 weeks)

| ID | Task |
|---|---|
| P3-1 | Mayo Members spec → build (section 4.1) |
| P3-2 | Mayo Shop 1 → 2 → 3 (section 4.2) |
| P3-3 | Mayo LMS (section 4.3), using Members/Shop hooks |
| P3-4 | Smaller plugins (section 4.4), one per week as platform demos |

### Phase P4: ecosystem

| ID | Task |
|---|---|
| P4-1 | `create-mayo-plugin` generator with templates (admin page, post type, shop extension) |
| P4-2 | Developer docs: tutorials "Your first admin page", "Your first post type", "Listen to Shop hooks" |
| P4-3 | Importers: WooCommerce products/orders CSV and REST, LearnDash courses (data only) |
| P4-4 | Hook reference generated from `mayocms/plugin` types on the docs site |

### Order and why

1. **P1-1 hooks + P1-3 admin pages + P1-5 models first**: every flagship plugin needs them, and they are the biggest gap.
2. **P1-4 content + P1-6 roles** next: Members and LMS depend on them.
3. **Payments (P2)** before Shop and paid Members, and it also unlocks paid marketplace items (revenue).
4. **Members → Shop → LMS**: Members is the smallest and proves roles + payments + access rules; Shop is the largest; LMS reuses both.

---

## Appendix A: core hooks to add first (~80)

WordPress names kept where the meaning is the same. Payloads are JSON (no objects with methods).

| Area | Actions | Filters |
|---|---|---|
| Lifecycle | `init`, `plugins_loaded`, `shutdown` | |
| Posts | `save_post`, `save_post_{type}`, `wp_insert_post`, `transition_post_status`, `before_delete_post`, `deleted_post`, `trashed_post`, `untrashed_post`, `post_updated` | `wp_insert_post_data`, `the_title`, `the_content`, `the_excerpt`, `excerpt_length`, `post_link`, `post_class`, `default_content` |
| Queries / archives | `pre_get_posts` | `posts_results`, `found_posts`, `the_posts` |
| Terms | `created_term`, `edited_term`, `delete_term` | `get_terms`, `term_link` |
| Comments | `comment_post`, `wp_insert_comment`, `transition_comment_status` | `pre_comment_approved`, `comment_text`, `preprocess_comment` |
| Users | `user_register`, `profile_update`, `delete_user`, `set_user_role`, `wp_login`, `wp_logout`, `wp_login_failed`, `password_reset` | `authenticate` (allow/deny only), `login_redirect`, `registration_errors` |
| Media | `add_attachment`, `delete_attachment` | `wp_handle_upload_prefilter` (allow/deny), `upload_mimes` (narrow only) |
| Front end | `template_redirect`, `wp` | `wp_head`, `wp_footer`, `body_class`, `document_title_parts`, `wp_nav_menu_items`, `the_permalink`, `template_include` (choose a plugin route) |
| Theme | `switch_theme`, `after_switch_theme` | |
| Options | `updated_option`, `added_option` | `pre_update_option_{name}` (own options) |
| REST | `rest_api_init` | `rest_pre_dispatch` (own routes), `rest_prepare_{type}` |
| Mail | `wp_mail_failed` | `wp_mail` (headers/subject/body of Mayo mails) |
| Cron / jobs | `job_started`, `job_failed` | `cron_schedules` (own intervals) |
| Admin | `admin_init`, `admin_menu` (declarative equivalent), `admin_notices` (declarative) | `admin_footer_text` |
| Forms | `form_submitted` | `form_validate` |
| Marketplace / plugins | `activated_plugin`, `deactivated_plugin`, `upgrader_process_complete` | |

**Not planned (different architecture):** `admin_enqueue_scripts` / `wp_enqueue_scripts` (replaced by declared static assets), `plugins_url` (use `/plugin-assets/<slug>/`), raw `$wpdb` queries (replaced by models), `the_editor` (TipTap/visual editor blocks instead).

## Appendix B: sources

Public documentation only: WordPress Plugin Handbook and Code Reference (developer.wordpress.org/plugins, /reference/hooks), the GPL FAQ (gnu.org/licenses/gpl-faq), WooCommerce and LMS product documentation pages for feature lists. No plugin source code was read or used for this plan.
