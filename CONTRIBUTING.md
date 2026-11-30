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

## Releases

1. Every PR adds a line under `## [Unreleased]` in `CHANGELOG.md` (Added / Changed / Fixed / Security / Breaking).
2. On a clean, up-to-date `main`: `npm run release -- 0.2.0`. It sets the same version in `mayocms` and `create-mayo`, dates the changelog section, commits `release: v0.2.0` and tags `v0.2.0`. It does not push or publish.
3. Check the commit, then `git push origin main --follow-tags`.
4. Versions: semver. While Mayo is 0.x, a minor bump may break things; list it under **Breaking**.
