# CI: what runs, what is required, and the flaky-test policy

Task 196. The workflows are `.github/workflows/ci.yml` (tests) and
`.github/workflows/docker.yml` (container image). This page is the readable
contract; if it and a workflow disagree, the workflow wins and this page is
the bug.

## What runs when

| Event | What runs |
| --- | --- |
| Pull request (code change) | Linux lint, build, typecheck; the unit/integration suite in 4 shards (`suite`); database suites when database code changed; browser tests (`e2e`) when the UI changed; dependency audit when dependencies changed. Docs-only changes skip the test work. |
| Push to `main` | Lint, build, typecheck and the 4 suite shards (the pull request already ran the rest; this proves the merged result). |
| Nightly, 20:17 UTC (`schedule`) | **Everything**: Windows, macOS and Linux test/install/installer runs, Node 24, coverage, all database suites, browser tests, audit. This is the full matrix, daily rather than weekly. |
| Pull request labelled `full-ci`, or manual dispatch | Same as nightly. Add the label before a release, and whenever a change touches OS-specific, install or packaging paths. A normal green PR is **not** full-matrix proof. |
| Docker files changed, manual, or a `v*` tag | `docker.yml` smoke: build the image, start it with no settings, reach `/setup`, restart and confirm the data volume (setup code) survives, and confirm it does not run as root. Publishing stays off unless the owner sets `DOCKER_PUBLISH_ENABLED=true`; a tag publish still has to pass the smoke job first. A weekly run, compose-file validation and a `HEALTHCHECK` wait are planned workflow updates, not yet in the workflow. |

If the `changes` job cannot work out what a pull request touched, everything
runs. Skipping is an optimisation, never a silent pass: a job with nothing to
do for a change reports success in seconds under its usual name.

## Database service jobs

The `database` job runs the **whole** suite (not a database-only subset)
against real servers, sharded: PostgreSQL 16 (3 shards), MySQL 8.0
(4 shards), MariaDB 11.4 (2 shards), each with a health-checked service
container and its data on a RAM disk. It runs when database code changed
(`packages/core/src/server/db/`, `services/db/`, test setup, migrations,
`scripts/test-db.mjs`, lockfile) and on every full run. SQLite is covered by
the normal `suite` shards.

## Required checks on `main`

`pr-gate` is the one check that decides: it waits for every other job and
fails if any failed or was cancelled (skipped / nothing-to-do counts as
passed). Branch protection also still lists the older job names, so **no job
or matrix value may be renamed or removed** without updating branch
protection first — a renamed check never reports and every pull request
waits forever. The check names CI reports are:

- `pr-gate`, `changes`, `node24`, `coverage`, `e2e`, `audit`
- `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)`
- `suite (1)`, `suite (2)`, `suite (3)`, `suite (4)`
- `install (ubuntu-latest)`, `install (macos-latest)`, `install (windows-latest)`
- `installer (ubuntu-latest)`, `installer (windows-latest)`, `installer (macos-latest)`
- `database (postgres, 1/3)` … `database (mariadb, 2/2)` (9 shard checks)
- `postgres`, `mysql`, `mariadb` (the legacy names, reported by `database-names`)

`packages/core/tests/unit/ci-workflow.test.ts` guards these names and the
shard layout. Which of them branch protection requires is set in GitHub
Settings → Branches and cannot be read from this repository; verify there
before changing any name. Never merge with a required check red or pending,
and never weaken a check, timeout or threshold to get green.

## Flaky tests: quarantine policy

A test is flaky when it fails and then passes on a re-run of the **same
commit**, or fails intermittently across runs with no related change.

1. **Do not just re-run to green and merge.** One re-run to confirm flakiness
   is fine; the failure still gets recorded (step 2) before merging, unless
   the failure is plainly infrastructure (runner lost, registry down) — say
   so on the pull request.
2. **File an issue** with the failing job, test name, commit, and the failure
   output or run link. Label it as a flaky test.
3. **Fix it in the same pull request if the cause is understood** (timing,
   ordering, shared state, real-clock or network dependence). That is always
   preferred over quarantine.
4. **Quarantine only when the cause is not yet understood** and the test is
   blocking unrelated work. Mark it, on the line above the skip:

   ```ts
   // QUARANTINE(#123, expires 2027-01-31)
   it.skip('the flaky thing', () => { /* ... */ });
   ```

   Rules, checked by `scripts/check-quarantine.mjs` (run it locally with
   `npm run ci:quarantine`; wiring it into CI is a planned workflow update):
   - Every unconditional skip/todo (`it.skip`, `test.skip`, `describe.skip`,
     `it.todo`, `xit`, `xtest`, `xdescribe`) needs the marker with a real
     issue number. Conditional skips (`describe.skipIf` for a database
     dialect or platform) are not quarantine.
   - Expiry is at most **30 days** out. When it passes, CI fails until the
     test is fixed, deleted, or renewed with a progress update on the issue.
   - Never quarantine a security, auth, migration or data-loss test without
     the owner's explicit say-so; those failing intermittently is a product
     bug until proven otherwise.
5. **No blanket retries.** Vitest/Playwright retry counts stay at zero so a
   flaky test is visible instead of silently absorbed. A retry may only be
   added for a named, issue-tracked case, never suite-wide.

## Running the same checks locally

```sh
npm run lint && npm run build && npm run typecheck
npm test                                  # SQLite suite
npm run ci:quarantine                     # quarantine markers
node scripts/test-db.mjs postgres         # needs a local server; see the script
docker build -t mayo:ci .                 # then run it and open /setup
```
