> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Testing Strategy & Test Guide (testing-guide.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines testing conventions, runner commands, test classifications, and quality gates for Mayo.

---

## 1. Testing Pyramid

```
       / \
      / E2E \       Playwright: Full Visual Setup & Post Publishing Flows (5%)
     /-------\
    / Integr. \     Supertest / Vitest: REST API, Auth & Drizzle DB Tests (25%)
   /-----------\
  /    Unit     \   Vitest: Zod Schemas, Password Hashing, Block Mappers (70%)
 /---------------\
```

---

## 2. Test Execution Commands

| Test Suite | Command | Purpose & Scope |
| :--- | :--- | :--- |
| **All Fast Tests** | `npm run test` | Executes all unit and integration tests via Vitest |
| **Unit Tests Only** | `npm run test:unit` | Tests isolated utilities, validators, and transformers |
| **Integration Tests** | `npm run test:integration` | Tests Express endpoints, SQLite migrations, and auth |
| **E2E Tests** | `npm run test:e2e` | Runs Playwright tests against live local test server |
| **Type Check** | `npm run typecheck` | Validates TypeScript compilation (`tsc --noEmit`) |
| **Lint & Format** | `npm run lint` | Runs ESLint and Prettier across all `.ts`, `.tsx`, `.astro` |

---

## 3. Integration Test Example: Setup Endpoint

```typescript
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server/server.js';

describe('GET /api/v1/setup/health', () => {
  it('should report uninstalled state when lockfile is absent', async () => {
    const app = createApp({ testMode: true });
    const response = await request(app).get('/api/v1/setup/health');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.isInstalled).toBe(false);
    expect(response.body.data.isNodeSupported).toBe(true);
  });
});
```

---

## 4. Test Isolation & Temporary Databases

To prevent test runs from polluting local development databases:
* Tests set `NODE_ENV=test` and `DATABASE_URL=:memory:` or use a temporary test file `data/test.db`.
* Each integration test suite runs Drizzle migrations on a clean in-memory SQLite instance before tests run and closes the handle in `afterAll()`.
