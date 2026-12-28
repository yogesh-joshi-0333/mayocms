# Deprecation policy

This applies to the public surfaces listed in [GOVERNANCE.md](../GOVERNANCE.md): REST API, plugin and theme APIs, CLI commands, configuration and environment variables, and database migrations.

Which versions get fixes and for how long (support windows, end of life, Node.js versions) is on the public [Versions and support](site/src/content/docs/reference/versions-and-support.mdx) page.

## Before 1.0 (now)

Mayo is pre-release, so breaking changes can happen, but they are never silent:

- Every breaking change is listed under **Breaking** in `CHANGELOG.md` in the same pull request that makes it.
- If a migration is needed, it ships with the change and runs automatically on update.
- Where practical the old form keeps working for at least one minor release and logs a warning that names the replacement.

## From 1.0

- A feature is first marked **deprecated**: documented as such, with the replacement, in the changelog and the docs, and (where it runs at runtime) a one-time warning in the log or `Deprecation` response header.
- It stays working for **at least two minor releases and 90 days**, whichever is longer, before removal in a **major** release.
- Security fixes may override this: if keeping an old behaviour is unsafe, it can be removed or restricted sooner. The changelog then says why.
- Database migrations that already shipped are never edited; fixes go in a new migration.

## Plugin and theme authors

The `ctx` API and manifest fields documented in `docs/extension-api.md` follow the same rules. Anything not documented there is internal and can change without notice.
