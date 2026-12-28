# Getting help

| You want to | Go here |
|---|---|
| Ask how to do something | Open an issue and add the `question` label. Read the [documentation](https://mayo.devyogesh.com/docs/) first; many answers are there |
| Report a bug | Open an issue with the **Bug report** form. It asks for the Mayo version and the output of `mayo doctor` |
| Suggest a feature, plugin or theme | Use the **Feature**, **Plugin** or **Theme** request template |
| Report a security problem | **Do not open an issue.** Follow [SECURITY.md](SECURITY.md) |
| Report a conduct problem | See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) |

GitHub Discussions are not switched on for this repository; use issues for questions.

## What to include in a bug report

The bug form asks for all of this:

- Mayo version: `npx mayo --version` in your site folder, or `npm run cli -- --version` in a clone of this repository.
- The output of `npx mayo doctor` (or `npm run cli -- doctor`). It checks Node, writable folders, disk space, native modules, the database, migrations and security settings, and shows folder paths you may want to replace.
- How Mayo is installed, the database (SQLite, PostgreSQL, MySQL or MariaDB), the operating system and Node.js version.
- Steps to reproduce, what you expected, what happened.
- Relevant log lines (remove passwords, tokens and keys first).

If a maintainer asks for more detail, `npx mayo diagnostics` prints a support bundle (versions, setting names and the doctor results, with secrets removed). Read it before you paste it.

## What is supported

- **Mayo core** (`mayocms`), `create-mayo`, and the free plugins and themes in this repository.
- **Versions:** Mayo has no published release yet, so only the newest code on `main` is supported. Which versions get fixes after the first release is on [Versions and support](https://mayo.devyogesh.com/docs/reference/versions-and-support/) and in the table in [SECURITY.md](SECURITY.md#supported-versions).
- **Node.js** 24.11+ or 26.13+, and the databases listed on [Databases](https://mayo.devyogesh.com/docs/develop/databases/) (PostgreSQL and MySQL/MariaDB are experimental).
- **Not covered here:** third-party plugins and themes (ask their author), your hosting provider's own setup, and custom code you added to Mayo.

## End of life

A Mayo version is **end of life (EOL)** when it no longer gets any fixes, including security fixes. The rule for when that happens is on the [Versions and support](https://mayo.devyogesh.com/docs/reference/versions-and-support/) page; the planned support windows there are proposed and not yet confirmed.

- An EOL version keeps running. Mayo never switches a site off because its version is old.
- Bugs reported against an EOL version are answered with a request to update first. If the bug still happens on a supported version, it is handled normally.
- Security problems in an EOL version are not fixed in that version; the advisory says which supported version has the fix.
- The changelog entry of the release that starts the countdown names the version that will reach end of life and the date.

## What to expect

Mayo is community-supported and in beta. Maintainers read new issues on a best-effort basis; there is no guaranteed response time for questions or bug reports.

**Proposed triage targets** (not final until the maintainer confirms them): a first reply to a new bug report within 3 working days, and within 1 day for a bug that breaks sites or loses data.

Security reports have their own proposed response targets in [SECURITY.md](SECURITY.md).
