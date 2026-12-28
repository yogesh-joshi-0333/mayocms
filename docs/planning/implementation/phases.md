> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Implementation Phases & Master Task List (phases.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This is the authoritative engineering roadmap and task execution list for Mayo. Tasks must be implemented sequentially according to their dependencies. Never mark an item complete without recorded verification evidence.

---

## Phase 1: Core Foundation & Visual Setup Wizard

* **Phase Goal**: Establish the unified Express.js + Astro SSR server, setup the SQLite/Drizzle persistence layer, and build the 5-minute visual setup wizard (`/setup`).
* **Prerequisites**: Node.js 20+ LTS installed.
* **Scope**: Express server, `@astrojs/node` middleware, Drizzle schema, `/setup` frontend and backend API.
* **Deliverables**: Runnable server, database migrations, functioning visual installer with automatic redirect.
* **Completion Criteria**: Clean checkout redirects to `/setup`; completing wizard initializes DB, hashes admin password, writes `installed.lock`, and redirects to `/admin/login`.
* **Testing Requirements**: Supertest integration tests for setup API; Playwright E2E test for complete wizard walkthrough.

### Phase 1 Tasks
- [x] **TASK-101**: Scaffold unified project structure with TypeScript, Express.js HTTP listener, and `@astrojs/node` middleware adapter in `src/server/server.ts`.
- [x] **TASK-102**: Configure Drizzle ORM and `better-sqlite3` database client with Write-Ahead Logging (`WAL`) mode in `src/server/db/`.
- [x] **TASK-103**: Author initial Drizzle migration schema covering `users`, `roles`, `permissions`, `site_settings`, and `sessions`.
- [x] **TASK-104**: Implement Visual Setup Wizard REST API endpoints (`GET /api/v1/setup/health`, `POST /api/v1/setup/install`) in `src/server/api/setup.ts`.
- [x] **TASK-105**: Build the React-based Visual Setup Wizard UI with 5-step form navigation and form validation under `src/admin/setup/`.

---

## Phase 2: Auth, RBAC & White-Label Admin Dashboard

* **Phase Goal**: Implement secure session-based authentication, role-based access control (RBAC), and scaffold the responsive, white-label Admin Dashboard SPA at `/admin`.
* **Prerequisites**: Phase 1 completed.
* **Scope**: Argon2id hashing, session cookies, RBAC middleware, React Admin SPA layout, settings view.
* **Deliverables**: Functional login page, session-guarded `/admin` dashboard, white-label branding customizer.
* **Completion Criteria**: Non-admin users cannot access administrative endpoints; changing brand logo and colors in admin updates dashboard styling dynamically.
* **Testing Requirements**: Auth integration tests covering login, session expiry, role restrictions, and CSRF protection.

### Phase 2 Tasks
- [x] **TASK-201**: Implement `AuthService` with Argon2id password hashing, session creation, and `mayo_session` cookie management in `src/server/services/auth/`.
- [x] **TASK-202**: Implement RBAC middleware `requireAuth` and `requirePermission` guards in `src/server/middleware/auth.ts`.
- [x] **TASK-203**: Build Admin Dashboard SPA foundation (Sidebar, Top Navigation Bar, Breadcrumbs, User Profile Menu) using React & Tailwind CSS in `src/admin/`.
- [x] **TASK-204**: Implement White-Label Branding Settings API (`GET /api/v1/settings`, `PUT /api/v1/settings`) and Admin Appearance UI.
- [x] **TASK-205**: Build User Management CRUD interface in `/admin/users` allowing administrators to create and invite users with assigned roles.

---

## Phase 3: Dynamic Schema & Custom Post Types (ACF Engine)

* **Phase Goal**: Enable visual creation of Custom Post Types and custom metadata fields directly from the admin dashboard without writing database migrations.
* **Prerequisites**: Phase 2 completed.
* **Scope**: Post type registry, custom field definitions, dynamic REST endpoints for registered types.
* **Deliverables**: Visual Schema Builder UI at `/admin/schema`, dynamic API router at `/api/v1/content/:postType`.
* **Completion Criteria**: Creating a post type (e.g., `portfolio`) dynamically generates sidebar menu item and dynamic CRUD endpoints.
* **Testing Requirements**: Contract tests verifying dynamic schema validation and custom field serialization.

### Phase 3 Tasks
- [x] **TASK-301**: Author Drizzle schema for `custom_post_types`, `custom_field_definitions`, and `post_custom_fields` tables.
- [x] **TASK-302**: Implement `SchemaService` with methods to register, list, and validate post types and fields in `src/server/services/schema/`.
- [x] **TASK-303**: Build the Visual Post Type & Field Builder UI in `/admin/schema` supporting text, date, number, image, and select fields.
- [x] **TASK-304**: Implement dynamic content router in Express generating `/api/v1/content/:postType` CRUD endpoints based on active post types.
- [x] **TASK-305**: Build generic post list and filter table view in the admin dashboard dynamically rendering registered post types.

---

## Phase 4: Block Editor & Media Library Pipeline

* **Phase Goal**: Integrate a Notion/TipTap headless block editor for content creation and build an automated media processing pipeline powered by Sharp.
* **Prerequisites**: Phase 3 completed.
* **Scope**: TipTap block editor, JSON block tree validation, media asset upload, automated WebP variant generation.
* **Deliverables**: TipTap editor in `/admin/posts/new`, drag-and-drop Media Library at `/admin/media`.
* **Completion Criteria**: Editor creates rich blocks (headings, hero, lists, quotes); image uploads produce 3 WebP variants automatically.
* **Testing Requirements**: Component tests for block manipulation; unit tests for Sharp image resizing and security MIME sniffing.

### Phase 4 Tasks
- [x] **TASK-401**: Integrate TipTap core editor with custom blocks (Hero, Heading, Quote, Gallery, Callout) in `src/admin/editor/`.
- [x] **TASK-402**: Implement Content Versioning & Revision history engine in `src/server/services/content/` archiving published edits.
- [x] **TASK-403**: Build `MediaService` using `multer` and `sharp` to process uploaded images into responsive WebP variants in `src/server/services/media/`.
- [x] **TASK-404**: Implement Media Asset REST API endpoints (`POST /api/v1/media/upload`, `GET /api/v1/media`) with MIME-type magic number validation.
- [x] **TASK-405**: Build the visual Media Library modal and standalone manager in `/admin/media` supporting search, ALT tags, and asset insertion into TipTap.

---

## Phase 5: Astro Dynamic Theme System & Public SSR Renderer

* **Phase Goal**: Connect Astro's SSR rendering pipeline to render published posts and dynamic blocks with zero JavaScript by default.
* **Prerequisites**: Phase 4 completed.
* **Scope**: Astro theme layouts, block component library, dynamic routing `/[...slug].astro`, SEO tags injection.
* **Deliverables**: Production-ready default theme (`src/client/themes/default/`), 95+ Lighthouse performance.
* **Completion Criteria**: Published posts render instantly at `/[slug]`; static content serves 0 KB client JS; Lighthouse score >= 95.
* **Testing Requirements**: Lighthouse CI performance audit; visual regression testing on rendered public pages.

### Phase 5 Tasks
- [x] **TASK-501**: Build Astro dynamic catch-all route `src/client/pages/[...slug].astro` querying `ContentService` directly for published content.
- [x] **TASK-502**: Create Astro native block component library (`HeadingBlock.astro`, `HeroBlock.astro`, `GalleryBlock.astro`, `CalloutBlock.astro`) in `src/client/components/blocks/`.
- [x] **TASK-503**: Implement default responsive theme layout (`Header.astro`, `Footer.astro`, `Navigation.astro`) reading global site settings.
- [x] **TASK-504**: Implement automated OpenGraph meta tags, Twitter cards, and Schema.org JSON-LD generation in `src/client/components/SEO.astro`.
- [x] **TASK-505**: Implement in-memory route caching layer for public SSR pages with instant cache invalidation upon post publication.

---

## Phase 6: Plugin Architecture & Form Builder Module

* **Phase Goal**: Implement the JavaScript event hook bus (`hooks.on`, `filters.apply`) and deliver the first official plugin: Visual Form Builder & Submissions.
* **Prerequisites**: Phase 5 completed.
* **Scope**: Plugin discovery, hook dispatcher, Form Builder schema, form block component, submission API.
* **Deliverables**: `src/server/services/plugins/` hook bus, `/plugins/form-builder` module with admin and Astro frontend support.
* **Completion Criteria**: Custom forms created in admin can be embedded into any post via a block; submissions store safely in DB and trigger email alerts.
* **Testing Requirements**: Unit tests for plugin hook priority and error boundaries; integration tests for public form submissions.

### Phase 6 Tasks
- [x] **TASK-601**: Implement `PluginEngine` event bus supporting `hooks.on(action, fn)` and `filters.apply(filter, val)` in `src/server/services/plugins/`.
- [x] **TASK-602**: Implement plugin loader scanning `plugins/` directory, reading `plugin.json` manifests, and mounting admin/api routes.
- [x] **TASK-603**: Author `FormBuilder` plugin backend (schema for `forms` and `form_submissions`, submission API) in `plugins/form-builder/`.
- [x] **TASK-604**: Build Form Builder Admin UI (drag-and-drop form fields, email notification settings) in `plugins/form-builder/admin/`.
- [x] **TASK-605**: Create `<FormBlock.astro>` component enabling interactive form rendering with Honeypot spam protection on public pages.
