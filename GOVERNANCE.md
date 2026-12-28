# Governance

Mayo is an MIT-licensed project. This page says who decides what, and how a change gets in.

## Roles

- **Maintainer** (currently the project owner, @yogesh-joshi-0333): merges pull requests, cuts releases, and makes the final call when contributors disagree.
- **Contributor**: anyone who opens an issue, a pull request or an RFC. No sign-up needed. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

New maintainers are invited by the existing maintainers after a sustained record of good reviews and fixes. Maintainers who are inactive for a year are moved to "emeritus" with thanks.

## How decisions are made

1. **Small changes** (bug fixes, docs, tests): a pull request with a passing CI run and one maintainer review.
2. **Larger changes** (new feature, new setting, anything that changes a public API, database schema, permission or security behaviour): open an **RFC** first (see [docs/rfcs/0000-template.md](docs/rfcs/0000-template.md)). Discussion stays open at least 7 days. The maintainer records the decision (accepted, declined, or deferred) in the RFC.
3. **Security-sensitive changes** are never weakened to ship faster. A change that lowers a security check needs an RFC and an explicit maintainer decision.

## Compatibility promises

Public surfaces are the REST API (`/api/v1`), the plugin and theme APIs documented in `docs/extension-api.md`, the CLI command names, `mayo.config` and environment variables, and the database migrations. They follow the [deprecation policy](docs/deprecation-policy.md).

## Releases, support and security policy

- The maintainer decides when a version is released and cuts it with the steps in [docs/release-checklist.md](docs/release-checklist.md). Publishing to npm and pushing the Docker image need a maintainer's approval each time.
- Which versions get fixes, for how long, and when a version reaches end of life is set on the [Versions and support](docs/site/src/content/docs/reference/versions-and-support.mdx) page. Security response targets are in [SECURITY.md](SECURITY.md), and triage targets in [SUPPORT.md](SUPPORT.md).
- Numbers in these documents marked **proposed** are not final. They become final only when the maintainer confirms them, and the "proposed" mark is then removed in a pull request. Changing a confirmed number later follows the "larger changes" route above (an RFC), and shortening a support window never applies to versions that are already released.
- The maintainer handles security reports privately and decides when an advisory is published (see SECURITY.md).

## Conduct and disputes

Reports about behaviour go through the process in the [Code of Conduct](CODE_OF_CONDUCT.md). Security reports go through [SECURITY.md](SECURITY.md), never public issues.
