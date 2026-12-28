> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Next work plan (after Plugin Platform v2 core)

Status: 2026-12-05. Owner: Joshi. Branch base: `feat/hooks-v2` (until merged to `main`).

## Order

| # | Work | Who | Blocked by | Done when |
|---|---|---|---|---|
| 1 | Antigravity follow-ups: DNS-rebinding fix, admin `chart`/`detail`/`tabs`, table paging/search (`AG_TASK.md`) | Antigravity | — | branch `feat/ag-platform-followups` pushed, log entry, Claude reviewed |
| 2 | Open PR `feat/hooks-v2` → `main`, CI once, fix failures | Owner opens PR; Claude fixes | owner | CI green on 3 OSes |
| 3 | Fix local Vitest crash on Windows ("failed to find the current suite") | Antigravity (`AG_TASK_2.md`) | — | `npx vitest run` works on this PC |
| 4 | Plugin blocks live preview in post editor; more filters (`document_title_parts`, `body_class`, `excerpt_length`, `post_link`) | Antigravity (`AG_TASK_2.md`) | — | tests + docs |
| 5 | MAC and premium themes use designed blog archive (`getArchiveLayout`) | Claude | — | archive design shows on every theme type |
| 6 | Publish developer docs and `plugin.schema.json` on mayo.devyogesh.com | Owner says yes; Claude uploads | owner approval | public URLs in docs |
| 7 | Payments core (P2-1): checkout, webhooks, refunds, contract tests with fake provider | Claude | owner picks provider (Stripe?) | contract tests pass |
| 8 | Stripe provider plugin (P2-2) | Claude | step 7 + provider keys in test mode | test-mode purchase in CI |
| 9 | Marketplace licence keys (P2-3) | Claude | step 8 | buy → key → install |
| 10 | Members, Shop, LMS flagship plugins (P3) | Claude + Antigravity | steps 7–9 for paid parts | one demo each |
| 11 | Ecosystem: `create-mayo-plugin` generator, tutorials, WooCommerce/LearnDash importers (P4) | Antigravity | — | docs + generator tests |

## Owner decisions needed
- Payment provider (step 7).
- Plugin JavaScript: keep off, or design an isolated option.
- Publish docs now (step 6).

## Rules that stay the same
- One agent per branch at a time. Antigravity and Claude never edit the same files in parallel.
- Commits under the owner's name only; no AI attribution; `[skip ci]` on routine commits; CI runs once per milestone.
- Security changes need a test that fails without the fix.
