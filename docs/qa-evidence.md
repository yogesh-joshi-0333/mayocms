# QA evidence bundles

A quality claim counts only with an evidence bundle. This page is the format
for freeze QA ([freeze-qa-checklist.md](freeze-qa-checklist.md)), release
proof, and any measured quality line. Without a bundle the honest state is
"not measured" — never lower a limit or tick a line on opinion.

## What every bundle contains

| Field | Example |
|---|---|
| Run id | `QA-2027-01-24-3` |
| Commit tested | full git SHA (not a branch name) |
| Date/time + time zone | `2027-01-24 15:30 IST` |
| OS + version | Windows 11 / macOS 15 / Ubuntu 24.04 |
| Node version | output of `node -v` |
| Database + version | SQLite / PostgreSQL 16 / MySQL 8 / MariaDB 11 |
| Exact commands | copied, not paraphrased |
| Exit codes | per command |
| Artefact | log file, screenshot, backup/bundle hash (SHA-256), or CI run link |
| Result | pass / fail / not measured, in one line |
| Limits | what this run does **not** prove |

## Rules

- A CI run counts only if the job actually ran. A skipped job that shows
  green is not proof; link the run and name the job.
- One bundle per matrix cell (OS × Node × database × path). Do not stretch a
  Linux/SQLite run into a Windows or PostgreSQL claim.
- Record failures in the same format, with the defect id. A retest is a new
  bundle naming the fix commit; keep the failing bundle.
- Hashes are recorded for anything a user downloads (tarball, bundle,
  backup) so the tested artefact and the shipped artefact can be compared.
- Secrets never go in a bundle: no tokens, passwords, setup codes, or `.env`
  contents. Redact before sharing; `mayo doctor` output is safe to attach.

## Template

```md
### QA-YYYY-MM-DD-n — <one-line result>
- Commit: <full SHA>
- When: <date time zone>
- Machine: <OS + version>, Node <version>, <database + version>
- Commands:
  - `<command>` → exit <code>
- Artefact: <link or file + sha256>
- Result: pass | fail (defect <id>) | not measured
- Does not prove: <limits>
```
