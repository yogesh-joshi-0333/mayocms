> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Visual Setup Wizard (visual-installer.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Visual Installer** provides a frictionless, zero-code, 5-minute web installation wizard at `/setup`. It verifies host system health, executes Drizzle database migrations, seeds the Super Admin account, configures initial site settings, and writes an immutable lockfile to prevent tampering.

## 2. Functional Requirements
* **FR-INST-001**: Detection of fresh install and route hijacking to `/setup`.
* **FR-INST-002**: Multi-step visual form interface (Health, DB, Site Info, Admin, White-Label).
* **FR-INST-003**: Database creation, migration execution, and admin user seeding.

## 3. Technology Dependencies
* React & Tailwind CSS (Frontend Wizard UI)
* Drizzle ORM (`drizzle-orm`, `drizzle-kit`)
* Argon2id (`argon2` password hashing)
* Zod (Server-side input validation)

## 4. Directory Structure
```
src/
├── server/
│   ├── api/setup.ts                # REST endpoints: /api/v1/setup/*
│   └── services/installer/
│       ├── health-check.ts         # Node version and write permissions audit
│       ├── migrate-runner.ts       # Executes initial Drizzle schema migrations
│       └── seeder.ts               # Seeds roles, admin user, default content
└── admin/
    └── setup/                      # React Wizard SPA component tree
        ├── SetupWizard.tsx         # Top-level wizard state machine
        ├── StepHealth.tsx          # Step 1: Health audit display
        ├── StepDatabase.tsx        # Step 2: Database selection
        ├── StepSiteInfo.tsx        # Step 3: Site name & tagline
        ├── StepAdminUser.tsx       # Step 4: Super admin creation
        └── StepBranding.tsx        # Step 5: Logo & primary color
```

## 5. Interfaces & Contracts
```typescript
export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  permissions: {
    dataDirectoryWritable: boolean;
    uploadsDirectoryWritable: boolean;
  };
}

export interface InstallPayload {
  siteTitle: string;
  tagline?: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword: string;
  databaseType: 'sqlite' | 'postgres' | 'mysql';
  databaseUrl?: string;
  branding?: {
    logoUrl?: string;
    primaryColor?: string;
  };
}
```

## 6. Data Ownership & Lifecycle
* **Ownership**: `data/installed.lock`, initial seed records in `users`, `roles`, and `site_settings`.
* **Lifecycle**: Active only when `installed.lock` is missing. Once completed, the module's mutating endpoints return `403 SETUP_LOCKED`.

## 7. Error Handling & Security Considerations
* If migrations fail mid-execution, database file is removed and setup state resets cleanly.
* Password must meet minimum 8 characters with lowercase, uppercase, and numbers.
* The installer lockfile cannot be overridden via HTTP; requires manual server file access.

## 8. Testing Requirements & Tasks
* Playwright E2E test verifying full wizard walkthrough from fresh clone to admin dashboard.
* **Related Tasks**: [TASK-104](../implementation/phases.md#task-104), [TASK-105](../implementation/phases.md#task-105).
