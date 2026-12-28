> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Database Design Specification (database-design.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines the relational database schema, tables, fields, data types, indexes, foreign key constraints, and migration strategies for Mayo.

---

## 1. Storage Engine & Dialect Strategy

* **Primary Engine**: SQLite via `better-sqlite3` (`11.5+`).
* **Connection File**: `data/mayo.db` (created automatically during `/setup`).
* **Operational Mode**:
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  ```
* **ORM & Migration Tool**: **Drizzle ORM** with `drizzle-kit`. Schemas are authored in TypeScript (`src/server/db/schema.ts`) and compile to portable SQL supporting SQLite, PostgreSQL, and MySQL.

---

## 2. Entity-Relationship Overview

```
 +---------------+          +---------------+          +---------------+
 |     users     |<---------|   sessions    |          |  taxonomies   |
 +---------------+          +---------------+          +---------------+
         |                                                     |
         | 1:N                                                 | 1:N
         v                                                     v
 +---------------+          +---------------+          +---------------+
 |     roles     |          |  post_terms   |--------->|     terms     |
 +---------------+          +---------------+          +---------------+
         ^                          ^
         | N:M                      | N:M
         v                          v
 +---------------+          +---------------+          +---------------------------+
 |  permissions  |          |     posts     |<---------|  custom_field_definitions |
 +---------------+          +---------------+          +---------------------------+
                                |       |                              |
                                | 1:N   | 1:N                          | 1:N
                                v       v                              v
           +--------------------+       +------------------------------+
           | post_revisions     |       |      post_custom_fields      |
           +--------------------+       +------------------------------+
```

---

## 3. Schema Definitions

### 3.1 Authentication & Users

```sql
-- Users Table
CREATE TABLE users (
    id TEXT PRIMARY KEY,                       -- UUID v4
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,               -- Argon2id string
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'active',     -- 'active', 'suspended', 'pending'
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_role ON users(role_id);

-- User Sessions Table
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,                       -- Secure random token
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip_address TEXT,
    user_agent TEXT,
    expires_at TEXT NOT NULL,                  -- ISO 8601 UTC
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);

-- Roles Table
CREATE TABLE roles (
    id TEXT PRIMARY KEY,                       -- 'super-admin', 'admin', 'editor', 'author', 'subscriber'
    name TEXT NOT NULL,
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0,      -- 1 = non-deletable system role
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Permissions Table
CREATE TABLE permissions (
    id TEXT PRIMARY KEY,                       -- e.g., 'posts:create', 'users:delete', 'settings:manage'
    description TEXT NOT NULL
);

-- Role-Permissions Join Table
CREATE TABLE role_permissions (
    role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);
```

### 3.2 Schema & Custom Post Types (ACF Engine)

```sql
-- Custom Post Types Registry
CREATE TABLE custom_post_types (
    id TEXT PRIMARY KEY,                       -- UUID v4
    slug TEXT NOT NULL UNIQUE,                 -- e.g., 'post', 'page', 'portfolio', 'product'
    singular_name TEXT NOT NULL,               -- e.g., 'Portfolio Item'
    plural_name TEXT NOT NULL,                 -- e.g., 'Portfolios'
    description TEXT,
    icon TEXT NOT NULL DEFAULT 'file-text',    -- Lucide icon name
    has_archive INTEGER NOT NULL DEFAULT 1,    -- 1 = enables /portfolios archive page
    menu_position INTEGER NOT NULL DEFAULT 20,
    supports_editor INTEGER NOT NULL DEFAULT 1,
    supports_thumbnail INTEGER NOT NULL DEFAULT 1,
    supports_excerpt INTEGER NOT NULL DEFAULT 1,
    supports_custom_fields INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_cpt_slug ON custom_post_types(slug);

-- Custom Field Definitions (ACF Equivalent)
CREATE TABLE custom_field_definitions (
    id TEXT PRIMARY KEY,                       -- UUID v4
    post_type_id TEXT NOT NULL REFERENCES custom_post_types(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,                   -- e.g., 'client_name', 'price', 'event_date'
    field_label TEXT NOT NULL,                 -- e.g., 'Client Name'
    field_type TEXT NOT NULL,                  -- 'text', 'textarea', 'number', 'boolean', 'date', 'image', 'select'
    is_required INTEGER NOT NULL DEFAULT 0,
    options_json TEXT,                         -- JSON array for select choices
    default_value TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    UNIQUE (post_type_id, field_key)
);
CREATE INDEX idx_cfd_post_type ON custom_field_definitions(post_type_id);
```

### 3.3 Content, Revisions & Media

```sql
-- Posts Master Table
CREATE TABLE posts (
    id TEXT PRIMARY KEY,                       -- UUID v4
    post_type_slug TEXT NOT NULL REFERENCES custom_post_types(slug) ON DELETE CASCADE,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    excerpt TEXT,
    content_blocks TEXT NOT NULL,              -- Structured JSON Block Tree from TipTap
    featured_image_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'draft',      -- 'draft', 'published', 'scheduled', 'archived'
    published_at TEXT,
    seo_title TEXT,
    seo_description TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (post_type_slug, slug)
);
CREATE INDEX idx_posts_type_slug ON posts(post_type_slug, slug);
CREATE INDEX idx_posts_status ON posts(status);
CREATE INDEX idx_posts_author ON posts(author_id);
CREATE INDEX idx_posts_published_at ON posts(published_at);

-- Post Custom Field Values
CREATE TABLE post_custom_fields (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    field_definition_id TEXT NOT NULL REFERENCES custom_field_definitions(id) ON DELETE CASCADE,
    field_value TEXT,                          -- Stored as string, cast based on field_type
    PRIMARY KEY (post_id, field_definition_id)
);
CREATE INDEX idx_pcf_post ON post_custom_fields(post_id);

-- Post Revisions Table
CREATE TABLE post_revisions (
    id TEXT PRIMARY KEY,                       -- UUID v4
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    title TEXT NOT NULL,
    content_blocks TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_revisions_post_id ON post_revisions(post_id);

-- Media Assets Table
CREATE TABLE media_assets (
    id TEXT PRIMARY KEY,                       -- UUID v4
    file_name TEXT NOT NULL,                   -- Stored filename: uuid.webp
    original_name TEXT NOT NULL,               -- Uploaded name: my-photo.jpg
    mime_type TEXT NOT NULL,                   -- 'image/webp', 'image/png', 'application/pdf'
    file_size INTEGER NOT NULL,                -- Bytes
    width INTEGER,                             -- Pixels (for images)
    height INTEGER,                            -- Pixels (for images)
    alt_text TEXT,
    variants_json TEXT,                        -- JSON: { thumbnail: '...', medium: '...', large: '...' }
    uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_media_uploaded_by ON media_assets(uploaded_by);
```

### 3.4 Platform Settings & Plugins

```sql
-- Global Site Settings
CREATE TABLE site_settings (
    key TEXT PRIMARY KEY,                      -- e.g., 'site_title', 'site_logo', 'primary_color'
    value TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 1,      -- 1 = accessible by Astro public frontend
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Installed Plugins Table
CREATE TABLE plugins (
    slug TEXT PRIMARY KEY,                     -- e.g., 'form-builder', 'ecommerce-stripe'
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0,
    config_json TEXT,                          -- Plugin-specific settings
    installed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

---

## 4. Migration & Maintenance Strategy

* **Version-Controlled Migrations**: Generated using `drizzle-kit generate:sqlite`. Migration files reside in `src/server/db/migrations/*.sql`.
* **Atomic Transactions**: All schema migrations execute inside a single `BEGIN IMMEDIATE ... COMMIT` block. If any migration fails, SQLite rolls back to the prior state cleanly.
* **Database Maintenance**:
  * Automated weekly `PRAGMA incremental_vacuum(1000);` to reclaim unallocated space.
  * Nightly online backups generated via SQLite Backup API: `data/backups/mayo-YYYY-MM-DD.db.bak`.
