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

## Conduct and disputes

Reports about behaviour go through the process in the [Code of Conduct](CODE_OF_CONDUCT.md). Security reports go through [SECURITY.md](SECURITY.md), never public issues.
