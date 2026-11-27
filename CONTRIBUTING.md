# Contributing to Mayo

Thank you for contributing to Mayo!

## Local Setup

Requirements: **Node.js 26 LTS** (`>=26.13.0 <27`, see `.nvmrc`).

```bash
npm install
npm run build
npm run dev
```

## Running Checks & Tests

```bash
npm run typecheck
npm test
```

## Commit Style

Use Conventional Commits:
- `feat(scope): ...`
- `fix(scope): ...`
- `chore(scope): ...`
- `docs(scope): ...`
- `test(scope): ...`

## Database Migrations Rule

**Never edit an existing migration file once committed to `main`.**

Always generate a new migration when changing `packages/core/src/server/db/schema.ts`:

```bash
npm --workspace=packages/core exec -- drizzle-kit generate
```

Update `packages/core/src/server/db/migrations/migrations.lock.json` only with newly added migration hashes. The test suite (`migrations-lock.test.ts`) will fail if any locked migration file is modified.
