> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Functional Requirements Specification (functional-requirements.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

Every functional requirement below represents an independently testable platform capability. Each requirement includes its unique identifier, component, priority, acceptance criteria, and verification method.

---

## 1. Visual Installer & Bootstrap (FR-INST)

### FR-INST-001: Automatic First-Run Detection & Redirection
* **Priority**: Critical (P0)
* **Component**: Core Server Middleware
* **Description**: When an unconfigured Mayo instance is accessed via any HTTP route, the system must detect that installation is incomplete and redirect the browser to `/setup`.
* **Acceptance Criteria**:
  * Given an environment without `installed.lock` or without an initialized database.
  * When a client issues a `GET` request to `/`, `/admin`, or any public route.
  * Then the server responds with a `302 Found` redirecting to `/setup`.
* **Verification Method**: Automated integration test using Supertest asserting `302` response to `/setup` on clean start.

### FR-INST-002: Visual 5-Minute Setup Wizard
* **Priority**: Critical (P0)
* **Component**: Visual Installer UI & API
* **Description**: The `/setup` route must render a multi-step visual wizard that allows non-technical users to configure system parameters without modifying code.
* **Acceptance Criteria**:
  * Step 1: System Health (checks Node.js version >= 20.18, checks write permissions on `data/` and `uploads/`).
  * Step 2: Database Selection (Default: 1-click SQLite; Advanced: PostgreSQL/MySQL credentials).
  * Step 3: Site Details (Site Name, Tagline, Primary Language).
  * Step 4: Super Admin Account Creation (Username, Email, Password >= 8 characters with strength validation).
  * Step 5: White-Label Branding (Site Logo upload, brand name, primary color selection).
* **Verification Method**: Playwright E2E browser automation verifying all 5 steps complete without errors.

### FR-INST-003: Database Initialization & Seeding
* **Priority**: Critical (P0)
* **Component**: Drizzle Migration & Seeding Engine
* **Description**: Submitting the final setup step must execute database migrations, seed default roles, create the Super Admin account, and generate standard starter pages (Home, About, Sample Blog Post).
* **Acceptance Criteria**:
  * All initial database tables created without errors.
  * Super Admin password securely hashed using Argon2id.
  * Default `installed.lock` created preventing re-execution of `/setup`.
  * Client redirected to `/admin/login` with a success toast.
* **Verification Method**: Integration test verifying database tables exist and subsequent `GET /setup` returns `403 Forbidden` or redirects to `/`.

---

## 2. Authentication, Authorization & User Management (FR-AUTH)

### FR-AUTH-001: Secure Session-Based Authentication
* **Priority**: Critical (P0)
* **Component**: Auth Engine
* **Description**: Users must authenticate using username/email and password to receive a secure, encrypted HTTP-only session cookie.
* **Acceptance Criteria**:
  * Valid credentials return `200 OK` with `Set-Cookie` header containing `sessionId`.
  * Cookie attributes include `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` (in HTTPS/production).
  * Invalid credentials return `401 Unauthorized` with canonical error `AUTH_INVALID_CREDENTIALS`.
* **Verification Method**: Automated test asserting cookie presence and attributes on successful login.

### FR-AUTH-002: Role-Based Access Control (RBAC)
* **Priority**: High (P1)
* **Component**: Auth & Middleware Engine
* **Description**: The system must enforce granular role-based permissions across API endpoints and admin UI views.
* **Acceptance Criteria**:
  * Out-of-the-box roles: `Super Admin` (full platform control), `Admin` (site & user management), `Editor` (all content publishing), `Author` (own content editing), `Subscriber` (public member access).
  * Requests to protected endpoints (e.g., `POST /api/v1/posts`) must evaluate user permissions before executing controller logic.
  * Unauthorized requests return `403 Forbidden` with error code `AUTH_FORBIDDEN`.
* **Verification Method**: Matrix integration tests asserting permission grants and rejections per role.

---

## 3. Dynamic Post Types & Custom Fields (FR-CPT)

### FR-CPT-001: Visual Custom Post Type Registration
* **Priority**: High (P1)
* **Component**: Schema Engine
* **Description**: Administrators must be able to visually create, edit, and delete Custom Post Types (e.g., `portfolio`, `product`, `team-member`) directly in the admin dashboard.
* **Acceptance Criteria**:
  * User can define slug, singular label, plural label, icon, menu position, and supported features (title, editor, thumbnail, excerpt, custom fields).
  * Created post types dynamically register in the admin sidebar navigation.
  * Dynamic REST endpoints automatically generate at `/api/v1/content/:postType`.
* **Verification Method**: API contract test creating a new post type and verifying successful query at `/api/v1/content/portfolio`.

### FR-CPT-002: Custom Fields Engine (ACF Equivalent)
* **Priority**: High (P1)
* **Component**: Schema Engine
* **Description**: Users can attach custom fields to any post type, supporting text, textarea, number, date, boolean, image, relation, and select dropdowns.
* **Acceptance Criteria**:
  * Custom field definitions persist in `custom_field_definitions`.
  * Custom field values for posts validate against field type constraints (e.g., date formats, number bounds).
  * Field values are returned alongside post records in API payloads under `customFields: { ... }`.
* **Verification Method**: Unit test verifying custom field schema validation and database persistence.

---

## 4. Visual Content & Block Editor (FR-EDIT)

### FR-EDIT-001: Notion/TipTap Style Block Editor
* **Priority**: High (P1)
* **Component**: Content Studio UI
* **Description**: Rich content editing must utilize a headless block editor supporting drag-and-drop ordering, slash commands (`/heading`, `/image`, `/columns`), and real-time formatting.
* **Acceptance Criteria**:
  * Editor outputs clean, structured JSON Block Trees preserving nesting and metadata.
  * Supported core blocks: Heading (H1-H6), Paragraph, Bullet List, Ordered List, Quote, Code Block, Image, Callout, Table, Columns, Button.
  * Pasted HTML is automatically parsed and sanitized into valid block structures.
* **Verification Method**: Browser component test checking block insertion, drag reordering, and exported JSON structure.

### FR-EDIT-002: Content Publishing Lifecycle & Revisions
* **Priority**: High (P1)
* **Component**: Content Engine
* **Description**: Posts support draft, scheduled, published, and archived states, with full revision history.
* **Acceptance Criteria**:
  * Saving a post updates the current draft without altering public published content.
  * Publishing promotes the draft to live status and updates `published_at`.
  * Every published revision is archived in `post_revisions` allowing rollback to earlier versions.
* **Verification Method**: Integration test testing draft -> publish -> edit -> rollback cycle.

---

## 5. Media Library & Processing Pipeline (FR-MEDIA)

### FR-MEDIA-001: Drag-and-Drop Media Uploads
* **Priority**: High (P1)
* **Component**: Media Service
* **Description**: Users can upload images (JPEG, PNG, WebP, SVG), documents (PDF), and videos directly into the media library.
* **Acceptance Criteria**:
  * Files are verified using MIME magic-number sniffing (preventing renamed `.php` or `.exe` uploads).
  * Uploaded files receive a unique UUID filename and are saved to `uploads/YYYY/MM/`.
  * Upload metadata (file size, dimensions, MIME type, ALT text) is recorded in `media_assets`.
* **Verification Method**: Test uploading valid image vs malicious file, asserting rejection of disguised executables.

### FR-MEDIA-002: Automated Responsive WebP/AVIF Generation
* **Priority**: Medium (P2)
* **Component**: Sharp Processing Worker
* **Description**: Image uploads automatically trigger asynchronous generation of optimized thumbnails and responsive variants.
* **Acceptance Criteria**:
  * Variants generated: `thumbnail` (300px wide), `medium` (800px wide), `large` (1400px wide), main WebP (1920px max), plus `original` kept.
  * Images converted to WebP format with quality compression factor 82.
  * API delivers `srcset` URLs for responsive frontend rendering.
* **Verification Method**: Unit test verifying image generation dimensions and compression ratios.

---

## 6. Astro Public Frontend & Theming (FR-THEME)

### FR-THEME-001: Dynamic Page Rendering via Astro SSR
* **Priority**: Critical (P0)
* **Component**: Astro Theme Engine
* **Description**: Astro renders incoming public requests dynamically by fetching post and block data from the internal service layer.
* **Acceptance Criteria**:
  * Visiting `/[...slug]` queries the database for matching published post.
  * Blocks from the post's Block Tree map directly to native Astro block components (`<HeadingBlock />`, `<ImageBlock />`).
  * Pure content pages output 100% static HTML with 0 KB client JavaScript.
* **Verification Method**: HTTP response audit confirming `<script type="module">` is absent on static blog posts.

### FR-THEME-002: White-Label Theme Customizer
* **Priority**: High (P1)
* **Component**: Theme & Settings Engine
* **Description**: Administrators can customize frontend colors, fonts, logos, header navigation, and footer text visually from `/admin/appearance`.
* **Acceptance Criteria**:
  * Settings stored in `site_settings` table.
  * Astro layouts dynamically inject CSS variables (e.g., `--color-primary`, `--font-body`) matching stored settings.
  * Changes appear immediately on public site refresh without rebuilding the application.
* **Verification Method**: E2E test altering primary color in admin and asserting computed CSS variable value on public home page.

---

## 7. Extensible Plugin & Form System (FR-PLUGIN & FR-FORM)

### FR-PLUGIN-001: Lifecycle Hook & Filter Event Bus
* **Priority**: High (P1)
* **Component**: Plugin Engine
* **Description**: The platform must expose an event bus providing `hooks.on(action, handler)` and `filters.apply(filter, value)` hooks mirroring WordPress's extensible architecture.
* **Acceptance Criteria**:
  * Core actions provided: `init`, `beforePostSave`, `afterPostPublish`, `registerAdminMenu`, `registerBlock`.
  * Core filters provided: `the_content`, `filterApiResponse`, `filterSeoMetadata`.
  * Faulty plugin hooks must catch errors safely without crashing the main Express process.
* **Verification Method**: Unit test verifying hook execution order and error isolation.

### FR-FORM-001: Visual Form Builder & Submissions
* **Priority**: High (P1)
* **Component**: Form Builder Plugin
* **Description**: Users can visually create forms (fields: text, email, message, dropdown, submit) and embed them into any post or page as a block.
* **Acceptance Criteria**:
  * Form configurations persist in `forms` table.
  * Form submissions validate field requirements server-side and persist in `form_submissions`.
  * Optional email notification dispatched on submission via transactional email service.
* **Verification Method**: Integration test submitting valid and invalid form data and asserting database persistence.
