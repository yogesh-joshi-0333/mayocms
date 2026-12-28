> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Coding Standards & Quality Guidelines (coding-standards.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines code style, TypeScript conventions, directory layouts, and pre-commit checks enforced across the Mayo repository.

---

## 1. TypeScript & Language Guidelines

* **Strict Type Checking**: `"strict": true` is enforced in `tsconfig.json`. Explicit type definitions are required for all public function arguments and return types.
* **No `any` Permitted**: The `any` type is strictly forbidden in core codebase. Use `unknown` with type narrowing (via type guards or Zod schemas) when dealing with arbitrary data.
* **Module System**: The repository uses native ECMAScript Modules (`"type": "module"` in `package.json`). All file imports must include file extensions or resolve through standard ESM module resolution.
* **Immutability by Default**: Prefer `const` over `let`. Never use `var`. Prefer pure transformation functions over in-place object mutations.
* **Async/Await**: Always use `async/await` syntax instead of raw `.then()/.catch()` Promise chains.

---

## 2. Directory Layout & File Organization

```
astro/
├── src/
│   ├── server/                     # Backend Express.js core
│   │   ├── api/                    # Route controllers & Express routers
│   │   ├── middleware/             # Security, auth, error handling middleware
│   │   ├── services/               # Business logic services
│   │   ├── db/                     # Drizzle schemas, migrations & SQLite client
│   │   └── server.ts               # Main HTTP entry point
│   ├── admin/                      # React White-Label Admin Dashboard
│   │   ├── components/             # Reusable UI widgets (Buttons, Modals, Tables)
│   │   ├── views/                  # Top-level route views (Posts, Schema, Settings)
│   │   ├── editor/                 # TipTap visual block editor integration
│   │   └── setup/                  # 5-minute visual setup wizard UI
│   ├── client/                     # Astro SSR frontend theme
│   │   ├── pages/                  # Astro dynamic catch-all route `[...slug].astro`
│   │   ├── layouts/                # Base HTML & theme shell layouts
│   │   └── components/blocks/      # Native Astro block renderers
│   └── plugins/                    # Modular plugins directory
├── data/                           # SQLite database & installed.lock (Git ignored)
├── uploads/                        # Media files and WebP variants (Git ignored)
└── tests/                          # Automated test suites
    ├── unit/
    ├── integration/
    └── e2e/
```

---

## 3. Naming Conventions

* **Files & Directories**: `kebab-case` (e.g., `visual-installer.ts`, `media-service.ts`, `button-primary.tsx`).
* **Classes & Interfaces**: `PascalCase` (e.g., `ContentService`, `IPluginManifest`).
* **Functions & Methods**: `camelCase` (e.g., `getPostBySlug`, `verifySessionToken`).
* **Constants & Environment Variables**: `UPPER_SNAKE_CASE` (e.g., `PORT`, `DEFAULT_PAGE_LIMIT`).
* **Database Tables**: Plural `snake_case` (e.g., `posts`, `custom_post_types`).
* **Database Columns**: Singular `snake_case` (e.g., `published_at`, `author_id`).

---

## 4. Pre-Completion Quality Checklist

Before submitting a pull request or marking any task completed:
1. `npm run typecheck` (zero TypeScript compiler errors).
2. `npm run lint` (zero ESLint errors or warnings).
3. `npm run test` (all unit and integration tests passing).
4. Verify that no hardcoded credentials or debug statements (`console.log`) remain.
