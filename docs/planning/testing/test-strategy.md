> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Quality Assurance & Testing Strategy (test-strategy.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document outlines the testing philosophy, automated test tooling, test levels, and quality gates for the Mayo platform.

---

## 1. Testing Philosophy & Standards

* **Evidence Before Assertion**: No task is marked complete without documented verification evidence (test runner logs, status codes).
* **Deterministic Execution**: Tests must never rely on live external networks, third-party APIs, or persistent shared state. All tests run against an in-memory SQLite database or isolated temporary files.
* **Shift Left**: Catch defects during development via strict TypeScript type checking (`tsc --noEmit`) and pre-commit linting.

---

## 2. Test Classification & Tooling

```
+-----------------------------------------------------------------------------------+
| End-to-End (E2E) Tests: Playwright                                                |
| * Tests full browser flows: 5-minute visual setup, post authoring, form submit    |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| Integration & Contract Tests: Supertest + Vitest                                  |
| * Tests REST endpoints, session cookies, RBAC authorization, Drizzle DB queries   |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| Unit Tests: Vitest                                                                |
| * Tests Zod schemas, Argon2 password hashing, Sharp image workers, TipTap blocks  |
+-----------------------------------------------------------------------------------+
```

---

## 3. Coverage Thresholds & Gates

* **Unit & Integration Coverage Target**: Minimum 85% branch coverage for `src/server/services/auth/`, `src/server/services/schema/`, and `src/server/services/content/`.
* **CI Quality Gate**: Pull requests must achieve 100% test pass rate across Vitest and Playwright test suites.
