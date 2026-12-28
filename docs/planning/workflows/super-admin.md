> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Workflow Guide: Super Administrator (super-admin.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Actor Profile & Responsibilities
The **Super Administrator** is the primary system owner with unrestricted access across the entire platform. Responsibilities include completing initial setup, configuring white-label branding, creating and managing users and roles, registering custom post types, managing media storage, activating plugins, and triggering database backups.

## 2. Permissions Assigned
* `system:manage` (Full control)
* `users:*` (Create, read, update, delete, role assignment)
* `schema:*` (Register post types, add custom fields)
* `settings:*` (White-label branding, database, email config)
* `plugins:*` (Install, activate, configure plugins)
* `posts:*` (Full publishing and revision rollback authority)

---

## 3. Core Operational Workflows

### 3.1 First-Time Setup Workflow
```
[ Step 1: Browse to http://localhost:4444/ ]
                       |
                       v
[ Step 2: Redirected to /setup (Visual Setup Wizard) ]
                       |
                       v
[ Step 3: Verify System Health (Node version & disk writes) ]
                       |
                       v
[ Step 4: Choose Database (SQLite Default or External Postgres/MySQL) ]
                       |
                       v
[ Step 5: Input Site Name, Super Admin Email & Password ]
                       |
                       v
[ Step 6: Upload Agency Logo & Choose Primary Theme Color ]
                       |
                       v
[ Step 7: Click "Complete Install" -> Redirect to /admin/login ]
```

### 3.2 White-Label Customization Workflow
1. Log in to `/admin` using Super Admin credentials.
2. Navigate to **Settings -> Appearance & White-Label**.
3. Upload custom admin logo and favicon.
4. Set **Brand Name** (replaces "mayo" across admin headers and emails).
5. Set **Footer Attribution** (e.g., *"Managed by Apex Digital Agency"*).
6. Pick primary brand accent color (e.g., `#4F46E5`).
7. Click **Save Settings** — dashboard immediately reflects new styling without page reload.

### 3.3 Custom Post Type Creation Workflow
1. Navigate to **Content Schema -> Post Types**.
2. Click **+ New Post Type**.
3. Provide details:
   * Slug: `portfolio`
   * Singular Name: `Case Study`
   * Plural Name: `Case Studies`
   * Icon: `briefcase`
4. Attach Custom Fields:
   * Field 1: `client_name` (Text, Required)
   * Field 2: `project_budget` (Number, Optional)
   * Field 3: `launch_date` (Date, Required)
5. Click **Save Schema** — "Case Studies" immediately appears in the admin navigation menu.

---

## 4. Edge Cases & Troubleshooting
* **Forgotten Super Admin Password**: If locked out of the dashboard, execute the CLI recovery tool directly on the server:
  ```bash
  npm run cli:reset-password -- --email admin@example.com --password NewSecurePassword123!
  ```
* **Database Backup Restoration**: If data corruption occurs, restore the database from the automated nightly backup in `data/backups/`.
