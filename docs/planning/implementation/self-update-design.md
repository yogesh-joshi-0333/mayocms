> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# One-click updates with rollback: design

Status: approved by the owner's delegation (2026-12-20); built in three phases (engine and CLI, supervisor, admin screen).

## Intent

A site owner can update Mayo from the admin with one click, and get back to the previous state if the update fails
or if they simply want the old version back. A failed update must never leave a site down.

## Goals

- Update from Admin → Updates and from the CLI (`mayo update`).
- Automatic rollback when the new version does not start or does not pass its health check in time.
- Manual rollback to one of the last two versions after a successful update.
- Only genuine releases can be installed (signed manifest, pinned integrity, no downgrade by an attacker).
- Safe on Windows, macOS and Linux (no shell strings, `node:path` everywhere).

## Non-goals and anti-goals

- No update of sites run from a git clone: they use `git pull` (the admin says so).
- No automatic updates without consent. An update is always started by an admin.
- Never run an unsigned or unverified package. Never weaken the plugin sandbox or CSP to make this work.
- Anti-goal: an update that "works" but leaves the database half-migrated with no way back.

## Approaches considered

1. **Replace files in place** (like a PHP CMS): not possible here; Mayo is an npm package with native dependencies.
2. **Run `npm install mayocms@x` from the server, supervised** (chosen): npm resolves and builds native dependencies;
   snapshots of `package.json`, `package-lock.json` and `node_modules/mayocms` make the swap reversible.
3. **Blue/green folders** (a new site folder per release, switch a symlink): safest, but needs symlinks (Windows
   restrictions) and doubles disk use. Kept for the managed-hosting product later.

## Design

**Release manifest.** `https://mayo.devyogesh.com/api/releases/latest.json` (override: `MAYO_UPDATE_URL`):
`{ version, publishedAt, notes, minNode, integrity (sha512 of the npm tarball), migrations: boolean, signature, keyId }`.
The signature is Ed25519 over the canonical JSON without `signature`, by a built-in marketplace key. The manifest is
fetched over HTTPS with no redirects, a size limit and a timeout.

**Checks before anything changes.** Valid signature; semver greater than the running version; `minNode` satisfied;
the site is a package install (not a git clone); free disk space; no other update running (lock file); the database
backup succeeds.

**Snapshot** (`data/updates/<from>-<timestamp>/`): `package.json`, `package-lock.json`, a copy of `node_modules/mayocms`,
a logical database backup, and `state.json`. The last two snapshots are kept.
A rollback puts these files back, then runs `npm install --prefer-offline --no-audit --no-fund` so the other packages the
update changed follow the restored lock file again; if that fails, the state message tells the owner to run `npm install`
(scan C5).

**Apply.** `npm install mayocms@<version> --save-exact --ignore-scripts=false --no-audit --no-fund` (argument array, no
shell, fixed cwd = site folder). Afterwards the installed tarball integrity in `package-lock.json` must equal the
manifest's `integrity`; otherwise roll back at once. Then the process exits with code 75 (restart requested).

**State machine** (`data/updates/state.json`, atomic writes): `idle → installing → pending-health → healthy` or
`→ rolling-back → rolled-back`. A boot that finds `pending-health` writes `healthy` only after the HTTP server listens and
`/api/v1/health` answers OK from inside the process.

**Supervisor (phase 2).** `mayo start` runs the server as a child process and restarts it on exit code 75. If a child
exits abnormally or fails to become healthy within 120 s while `pending-health`, the supervisor restores the snapshot,
restores the database backup if migrations ran, and starts the previous version. The supervisor is small and never changes
during an update, so it is the part that can always recover.

**Manual rollback.** Admin → Updates lists the kept snapshots. Rolling back restores the files, and the database as it
was before the update. Content created since then would be lost, so the screen says so and offers an export first.

**Security.** Admin only (`system:manage`, step-up for password); CSRF protected; rate limited; no user input reaches a
command line except a version string matched by a strict regex; an audit log entry for every step.

## Left to the builder

File layout inside `services/system/updater/`; exact copy for admin messages; polling interval of the progress screen.
