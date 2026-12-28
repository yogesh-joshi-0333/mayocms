> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Automated Regression Testing Strategy (regression-strategy.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details automated regression testing, CI workflows, and protection policies designed to prevent functional regressions in Mayo.

---

## 1. Automated Regression Suite Execution

Regression tests run automatically on every pull request and push to `main` via GitHub Actions:

```yaml
name: CI Regression Pipeline
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'
      - run: npm ci
      - run: npm run typecheck
      - run: npm run lint
      - run: npm run test:unit
      - run: npm run test:integration
      - run: npx playwright install --with-deps
      - run: npm run test:e2e
```

---

## 2. Regression Protection Rules

1. **Bug-Driven Regression Tests**: Whenever a bug is reported, a failing automated regression test reproducing the issue must be merged *before or alongside* the fix.
2. **Contract Preservation**: API response envelopes, error schemas, and status codes are covered by immutable contract tests to prevent breaking frontend consumers.
3. **Database Migration Reversibility**: All Drizzle database migrations are tested for clean up-and-down execution against a temporary SQLite instance.
