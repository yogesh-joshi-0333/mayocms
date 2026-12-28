> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Acceptance Criteria Specification (acceptance-criteria.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines observable, binary acceptance criteria for core user journeys and features using the standard **Given / When / Then** format.

---

## 1. Visual Setup Wizard Journey (FR-INST)

### Scenario 1: First-Run Redirect to Setup
```gherkin
Given a fresh installation of mayo with no database initialized
When a user navigates to "http://localhost:4444/" in their browser
Then the server responds with HTTP status 302
And the browser is redirected to "http://localhost:4444/setup"
And the Visual Setup Wizard step 1 (System Health) is displayed.
```

### Scenario 2: Successful 5-Minute Installation
```gherkin
Given the user is on step 4 of the Setup Wizard
When the user submits valid site details:
  | Field        | Value                 |
  | Site Title   | Acme Corporation      |
  | Admin User   | admin                 |
  | Admin Email  | admin@acme.com        |
  | Password     | SecurePass!2026       |
  | Database     | SQLite (Default)      |
Then the backend creates database file "data/mayo.db"
And all Drizzle schema migrations execute successfully
And the Super Admin user is created with an Argon2id password hash
And the "data/installed.lock" file is created
And the browser is redirected to "http://localhost:4444/admin/login" with a success notification.
```

### Scenario 3: Setup Lock Prevention
```gherkin
Given the system has already been installed and "data/installed.lock" exists
When any user attempts to navigate to "http://localhost:4444/setup"
Then the server rejects the request with HTTP status 403 Forbidden
And the user is redirected to the home page "/"
And no re-installation or database tampering can occur.
```

---

## 2. Admin Authentication & Role Control (FR-AUTH)

### Scenario 1: Valid Administrator Login
```gherkin
Given an installed mayo instance with an active user "admin@acme.com"
When the user submits valid credentials via "POST /api/v1/auth/login"
Then the server responds with HTTP status 200 OK
And the response includes JSON envelope "{ success: true, data: { user: { role: 'super-admin' } } }"
And the response sets an "HttpOnly", "SameSite=Lax" session cookie named "mayo_session"
And subsequent requests with this cookie have access to protected "/api/v1/admin/*" routes.
```

### Scenario 2: Role Authorization Enforcement
```gherkin
Given an authenticated user with role "Author"
When the user attempts to delete another user via "DELETE /api/v1/users/usr_123"
Then the server intercepts the request via RBAC middleware
And responds with HTTP status 403 Forbidden
And returns canonical error code "AUTH_FORBIDDEN"
And the target user record remains untouched in the database.
```

---

## 3. Custom Post Types & Visual Editing (FR-CPT & FR-EDIT)

### Scenario 1: Registering a New Post Type
```gherkin
Given an authenticated Super Admin on "/admin/schema"
When the user fills out the Post Type Form:
  | Field          | Value          |
  | Slug           | portfolio      |
  | Singular Label | Portfolio Item |
  | Plural Label   | Portfolios     |
  | Icon           | briefcase      |
And clicks "Save Post Type"
Then the record is inserted into "custom_post_types"
And the admin sidebar navigation immediately displays "Portfolios"
And querying "GET /api/v1/content/portfolio" returns HTTP 200 OK with an empty array.
```

### Scenario 2: Creating and Publishing a Post with Blocks
```gherkin
Given an Editor user on "/admin/posts/new"
When the user inputs title "Announcing Our New Platform"
And inserts a Hero block with headline "Next Generation CMS"
And clicks "Publish"
Then a post record is saved in "posts" with status "published"
And the TipTap block tree is stored as valid JSON in "content_blocks"
And the public route "http://localhost:4444/post/announcing-our-new-platform" immediately renders the post
And the rendered HTML contains the Hero block headline with zero client-side JavaScript.
```

---

## 4. Media Asset Optimization (FR-MEDIA)

### Scenario 1: Image Upload and Automatic WebP Conversion
```gherkin
Given an authenticated Author uploading a 4MB JPEG image "hero-banner.jpg"
When the upload is received at "POST /api/v1/media/upload"
Then the server verifies image magic bytes (not just ".jpg" extension)
And Sharp generates three WebP variants:
  | Variant   | Max Width | Format |
  | thumbnail | 150px     | webp   |
  | medium    | 600px     | webp   |
  | large     | 1200px    | webp   |
And returns HTTP 200 OK with asset URLs and metadata
And the original file is preserved securely.
```

---

## 5. Plugin Hook Extension (FR-PLUGIN)

### Scenario 1: Plugin Hook Mutation of Post Content
```gherkin
Given an active plugin registered with hook "filters.apply('the_content', fn)"
When a public visitor requests "GET /post/announcing-our-new-platform"
Then Astro calls the filter hook before rendering HTML
And the plugin injects an automated reading-time banner
And the visitor sees "Reading time: 3 min" at the top of the article.
```
