# Freeze QA checklist

Use this list during a release freeze: no new features, fault fixes and
docs/release notes only. Every check that counts needs an evidence bundle
(see [qa-evidence.md](qa-evidence.md)); a check without one is "not
measured", never a pass. Record the exact commit (SHA) tested in every run.

## Freeze rules

- [ ] Record the freeze-start `main` SHA. All QA runs name the SHA tested.
- [ ] Merges only for launch-blocking faults and docs/release notes; each fix
      is a branch + PR + green checks + a regression test, in the smallest
      batch (migration/security fixes stay small).
- [ ] No new packages, no release tag, no publishing, no DNS/infra change
      without the maintainer's explicit approval (see
      [release-checklist.md](release-checklist.md)).
- [ ] Defect log open: id, severity, SHA, OS/Node/database, steps to
      reproduce, evidence link, fix PR, retest SHA. P0 = data loss, cannot
      install, cannot sign in, or a broken security boundary. P1 = a core
      flow is broken with a workaround. P2/P3 = fix only if zero-risk.

## A. Install proof

Each cell: install → setup wizard → first admin → publish one post → restart
→ post still there → sign out/in.

| Path | Windows | macOS | Linux |
|---|---|---|---|
| One-liner, Node 24 present | ☐ | ☐ | ☐ |
| One-liner, Node 26 present | ☐ | ☐ | ☐ |
| One-liner, no Node (installer downloads + verifies) | ☐ | ☐ | ☐ |
| Manual `npm install` / `npm run build` / `npm start` | ☐ | ☐ | ☐ |
| Docker | — | ☐ | ☐ |

- [ ] Non-admin user; nothing written outside the install folder.
- [ ] Site folder path with spaces and non-ASCII characters.
- [ ] Port already taken → clear error or the documented `PORT` path works.
- [ ] Wrong setup code refused; setup cannot be re-run after install.
- [ ] Install interrupted mid-way → re-running recovers or fails safely.
- [ ] Fresh install on PostgreSQL and on MySQL/MariaDB, including readable
      errors for a wrong password or unreachable host.
- [ ] 3–5 people install and publish unaided, using only the public docs,
      timed; every stop becomes a doc fix or a defect.

## B. Update proof

- [ ] Fixture sites with real data at each earlier supported schema version;
      update each to the freeze commit on SQLite, PostgreSQL and
      MySQL/MariaDB; compare counts and spot-check content before/after.
- [ ] `update:check` / `update:status` report truthfully, including offline.
- [ ] Admin and CLI update paths both exercised; destructive CLI commands
      need `--yes` without a terminal (exit 4, nothing changed).
- [ ] A pre-update backup is taken automatically and named in the output.
- [ ] `update:rollback` after a successful update → site works, data intact.
- [ ] Update interrupted mid-migration → restart completes it or refuses
      cleanly with recovery instructions; no half-updated site is served.
- [ ] A second concurrent migration/update is refused.
- [ ] A tampered old migration is refused (immutable history).
- [ ] An incompatible plugin is disabled with a clear admin notice.
- [ ] Older code on a newer database fails safe with a clear message.

## C. Backup / restore proof

- [ ] `backup:create` → wipe → `backup:restore` on all three engines;
      posts/users/settings/media counts and file hashes match the manifest.
- [ ] Bundle moved to a different machine/OS/path → check → restore → site
      works, media addresses resolve.
- [ ] Restore onto a different engine, with data comparison.
- [ ] Corrupt cases refused with the live site untouched: truncated bundle,
      changed bytes, bundle from another site, bundle from a newer schema,
      missing media, not enough disk/permissions.
- [ ] Backups contain no plaintext secrets; backup download needs admin
      sign-in; backup files are not reachable by guessing an address.
- [ ] Restore asks for confirmation and takes a pre-restore snapshot first.

## D. Cross-OS and browser proof

- [ ] Full CI on the freeze commit actually ran (not skipped) and is green:
      Windows/macOS/Linux × Node 24/26, including install + start + one
      post per OS. Record the run link.
- [ ] Native modules install cleanly per OS without admin rights.
- [ ] Paths with spaces/unicode, long paths, line-ending and filename-case
      collisions handled or refused clearly.
- [ ] Scheduled post and scheduled backup fire at site-local time when the
      server time zone differs.
- [ ] Real-browser smoke: sign in, editor day (write, picture, category,
      preview, schedule, trash/restore, duplicate, revision restore), media
      upload, theme activate, plugin consent; desktop + phone width,
      keyboard-only pass on sign-in/editor, console clean.

## E. Launch surface

- [ ] Security smoke: roles/permissions spot-checks, plugin sandbox and
      consent cannot be bypassed by a fresh-install default, security
      headers on admin and public pages, setup/reset/two-factor flows,
      sign-in rate limits.
- [ ] Public smoke: home, post, page, archive, author, tag, search, sitemap,
      feeds, 404, redirects.
- [ ] `npm audit` on the freeze commit: no high-severity issue in production
      dependencies, or a documented maintainer-accepted exception.
- [ ] Docs truth pass: every command in the install, upgrade, backup and CLI
      docs run verbatim once during A–D; fix wording where reality differs.
- [ ] Release notes drafted from merged PRs: features, breaking changes with
      what to do, upgrade path, honest known limits.
- [ ] Version and changelog prepared; tag/publish only on maintainer approval.

## Go / no-go

**Go** requires: zero open P0; every P1 fixed or accepted in writing with a
workaround in the release notes; the one-liner install row green on all three
OSes; B and C proven or carried as explicit known limits; unaided-installer
stops resolved as doc fixes or defects; the release artefact built from the
tested SHA with its hash recorded.

**No-go / delay:** any data-loss or security-boundary P0 without a tested
fix; update-from-old-schema failure on any engine; restore failure in the
wipe test; installer failure on a clean machine of any supported OS.
