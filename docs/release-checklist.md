# Release checklist

Use this list every time a Mayo version is cut. It only describes the steps; it does not change them. The tools it refers to are maintained separately:

- `scripts/release.mjs` (`npm run release -- <version>`): bumps the version, dates the changelog, commits and tags. It never pushes or publishes.
- `.github/workflows/release.yml`: runs when a `v*` tag is pushed. It is maintained separately from this doc (by the maintainer); if it changes, update the "What the release workflow does" section below in the same PR.

Nothing here publishes anything by itself. Publishing to npm and pushing the Docker image are switched off until the maintainer turns them on (see "Switches" below).

## 1. Before the release

- [ ] Decide the version (semver; see [Versions and support](site/src/content/docs/reference/versions-and-support.mdx)). In 0.x a minor version may contain breaking changes; a patch never does.
- [ ] `main` is green: the last CI run on `main` passed (lint, build, typecheck, tests on Node 24 and 26, the `create-mayo` install test on all 3 OSes, browser tests, dependency audit, PostgreSQL/MySQL/MariaDB suites).
- [ ] No open pull request that is meant to be in this release.
- [ ] `CHANGELOG.md`: the `## [Unreleased]` section has entries, and every breaking change is under **Breaking** with what to do. Security fixes are under **Security** without exploit details if the advisory is not published yet.
- [ ] If this release ends support for an older version (see the support tables on the Versions and support page), the changelog says which version reaches end of life and on what date, the page is updated, and `RELEASE_LINES` in `packages/core/src/server/services/system/support-status.ts` gains the new line (with `securityUntil: null`) and the end date for the line that stops getting security fixes — that table drives the admin end-of-life banner.
- [ ] Security advisories that this release fixes are ready to publish (draft advisories with affected and fixed versions filled in).
- [ ] Docs match the code: the Versions and support page, `docs/extension-api.md` and the plugin API reference for any plugin/theme change, `docs/deprecation-policy.md` for deprecations.
- [ ] `npm audit --omit=dev --audit-level=high` reports nothing (the same check CI runs).
- [ ] Optional on your own machine: `npm run ci:local` runs the CI steps on one OS.
- [ ] Rehearse the release workflow without tagging: run **Actions → Release → Run workflow** (`workflow_dispatch`) on `main`. It builds, packs, checks the tarball install, writes the SBOM and checksums and uploads them as a workflow artefact — it creates no GitHub release and publishes nothing (the publish job only runs for a `v*` tag). Download the artefact and check `SHA256SUMS.txt` against the files. A green rehearsal is the proof that the SBOM step works; a local dry run (below) is the fallback when Actions cannot be used.
- [ ] Evidence bundle started (see below): commit, artefact hashes, check runs, and what is not proven.

## 2. Cut the release

- [ ] On a clean, up-to-date `main`: `npm run release -- <version>`.
  It refuses a version that is not strict semver or not newer than the current one, a dirty tree, a branch other than `main`, an already-existing `v<version>` tag, mismatched package versions, or an empty `[Unreleased]` section — all before writing anything; if a later step fails before the commit, the edited files are restored. It sets the same version in `packages/core` (`mayocms`) and `packages/create-mayo`, refreshes the lockfile, turns `[Unreleased]` into `[<version>] - <date>`, commits `release: v<version>` and makes the annotated tag `v<version>`.
- [ ] Check the commit (`git show`): only `CHANGELOG.md`, `package-lock.json` and the two `package.json` files changed, and the changelog section reads well.
- [ ] Push: `git push origin main --follow-tags`.

Note: the code is at 0.1.0 and `CHANGELOG.md` already has a `[0.1.0]` section, but no `v0.1.0` tag exists. `npm run release -- 0.1.0` is therefore refused; the first release through the script has to be a newer version (for example 0.1.1 or 0.2.0). Tagging `v0.1.0` by hand instead is a maintainer decision.

## 3. What the release workflow does

> Pending workflow update: artifact attestation (step 4), pre-release
> marking and the `next` dist-tag (steps 5-6), the SBOM parse/component
> check and the checksum re-check before publishing are not in the workflow
> files yet. Until that update lands, treat those items below as planned,
> not as proof a release already has them.

When the tag arrives, `release.yml`:

1. checks that the tag matches the version in both `package.json` files and that `CHANGELOG.md` has a section for it (it stops otherwise);
2. builds, packs `mayocms` and `create-mayo` with `npm pack`, and checks that the core package contains `dist/server/cli.js` and the migrations and that `npx mayo --help` runs from a clean install of the tarball;
3. writes a CycloneDX SBOM (`mayocms.sbom.cdx.json`) of a production install of the packed tarball, checks that it parses and lists components, and writes `SHA256SUMS.txt` for every file;
4. attests the tarballs and the SBOM with GitHub artifact attestations (build provenance signed for this workflow run), so a download can be checked with `gh attestation verify <file> --repo yogesh-joshi-0333/mayocms`;
5. creates the GitHub release for the tag with the tarballs, the SBOM and the checksums attached (marked as a pre-release when the version has a `-` part);
6. only if the repository variable `RELEASE_PUBLISH_ENABLED` is `true`, and only after a person approves the `release-publish` environment: re-checks the downloaded artefacts against `SHA256SUMS.txt`, then publishes the very same tarballs to npm with `npm publish --provenance` (npm provenance links the package to this workflow run; a pre-release version goes to the `next` dist-tag, never `latest`).

`docker.yml` also runs on the tag: it builds the image (amd64) and runs the start/restart smoke test. Only when `DOCKER_PUBLISH_ENABLED` is `true` does it then build for amd64 and arm64 and push `ghcr.io/yogesh-joshi-0333/mayocms:<tag>`, plus `:latest` for a non-pre-release version only.

## 4. After the tag

- [ ] The Release workflow passed and the GitHub release has the two `.tgz` files, `mayocms.sbom.cdx.json` and `SHA256SUMS.txt`.
- [ ] Download one tarball and check it against `SHA256SUMS.txt`, and check its attestation: `gh attestation verify mayocms-<version>.tgz --repo yogesh-joshi-0333/mayocms`.
- [ ] If publishing is on: approve the `release-publish` environment, then check that `npm view mayocms version` and `npm view create-mayo version` show the new version and that the npm page shows provenance. In a throwaway project that installs the new version, `npm audit signatures` verifies the registry signatures and provenance attestations of what was installed.
- [ ] Install test from the registry (when published): `npm create mayo@latest test-site`, start it, run the setup wizard, `npx mayo doctor`.
- [ ] Publish the security advisories this release fixes.
- [ ] Update the support tables on the Versions and support page if a version reached end of life (the `RELEASE_LINES` table in the code was updated before the release, above).
- [ ] Docs site: rebuild and deploy if docs changed (`docs/site`).

## 5. If something goes wrong

- The workflow failed before the GitHub release was made: fix on `main` and cut the next patch version. Do not move or reuse a tag that has been pushed.
- A broken version reached npm: publish a fixed patch version. `npm deprecate mayocms@<version> "<reason>"` warns people who install it. Unpublishing is a last resort (npm limits it) and breaks sites that pinned the version.
- The publish job failed between the two packages (one published, one not): do not re-run blindly — the published one cannot be published again at the same version. Publish only the missing tarball from the same workflow artefact, or cut the next patch version for both.
- A site that updated with `mayo update` can go back with `mayo update:rollback <snapshot>`.

## Evidence bundle (keep with the release)

Every claim in the release notes needs a run behind it, not an opinion.
Record one evidence bundle per release and keep it with the release notes:

| Field | Example |
|---|---|
| Commit | the exact SHA the artefact was built from |
| Artefact | tarball names + SHA-256 (`SHA256SUMS.txt` from the workflow) |
| SBOM | `mayocms.sbom.cdx.json` attached to the GitHub release |
| Provenance | Release workflow run URL; `gh attestation verify` result for one tarball; npm provenance shown on the package page (when published) |
| Checks | each command or CI run, its URL or exit code, OS + Node + database engine |
| Backup/restore | the `npm run backup:rto-smoke` JSON line, plus a real backup restored into a copy |
| Not proven | anything not run (an OS, an engine, a browser), named plainly |

A skipped or cancelled CI job is not proof: record only runs that actually
ran and passed. If a check could not run, the release notes carry it as a
known limit instead of a claim.

### SBOM dry run (before the first tag)

The release workflow writes the SBOM from a production install of the packed
tarball. To rehearse that step locally, without tagging or publishing:

```sh
npm run build
mkdir -p /tmp/mayo-sbom-check && cd /tmp/mayo-sbom-check
npm pack /path/to/mayocms/packages/core
mkdir app && cd app && npm init -y >/dev/null
npm install ../mayocms-*.tgz --omit=dev --ignore-scripts
npm sbom --sbom-format cyclonedx --omit=dev > mayocms.sbom.cdx.json
node -e "const s=require('./mayocms.sbom.cdx.json'); if(s.bomFormat!=='CycloneDX'||!s.components?.length) process.exit(1); console.log(s.components.length,'components')"
```

This mirrors the workflow step exactly (same install flags). A CycloneDX
file that parses and lists the production dependencies means the workflow
step has what it needs; `npm sbom` refusing with `ESBOMPROBLEMS` means the
installed tree has a problem (for example two versions of one package where
the ranges disagree) and the workflow would fail the same way. This dry run
publishes nothing. The `workflow_dispatch` rehearsal above is still the
stronger proof, because it runs the workflow itself.

## Switches (maintainer only)

| Switch | Where | Default | Effect |
|---|---|---|---|
| `RELEASE_PUBLISH_ENABLED` | repository variable | not set | `true` lets the publish job run after approval |
| `release-publish` environment reviewers | repository settings → Environments | to be set | the person who must approve each npm publish |
| `NPM_TOKEN` | repository secret | not set | npm token used by the publish job |
| `DOCKER_PUBLISH_ENABLED` | repository variable | not set | `true` lets `docker.yml` push the image on a `v*` tag |
