> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Local Development Workflow (development-workflow.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document outlines the standard local developer workflow, hot-reloading configurations, and command scripts for building Mayo.

---

## 1. Development Scripts

```json
{
  "scripts": {
    "dev": "tsx watch src/server/server.ts",
    "build": "npm run build:admin && npm run build:astro && npm run build:server",
    "build:admin": "vite build --config src/admin/vite.config.ts",
    "build:astro": "astro build",
    "build:server": "tsc -p tsconfig.server.json",
    "start": "node dist/server/server.js",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:e2e": "playwright test",
    "lint": "eslint . --ext .ts,.tsx,.astro",
    "typecheck": "tsc --noEmit",
    "db:generate": "drizzle-kit generate:sqlite",
    "db:migrate": "tsx src/server/db/migrate.ts"
  }
}
```

---

## 2. Local Hot-Reloading

During local development:
* The backend runs via `tsx watch` for instant TypeScript re-compilation upon server-side file changes.
* The Admin SPA runs via Vite HMR for instant React component updates.
* The Astro SSR engine hot-reloads theme layouts and block components upon save.
