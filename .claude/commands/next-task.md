---
description: Pick the next free task from docs/TASKS.md and work through the queue
---

Work on Mayo's task queue, following the repository's own rules.

1. Run `git pull`, then read `AGENTS.md` and `docs/TASKS.md` (the whole file), and the last 5 entries at the bottom of `docs/AGENT_LOG.md`.
2. Run `gh pr list --state open`. If an open PR is an earlier session's unfinished work on a Ready task, finish or merge it first.
3. Take the first free task under "Ready now" in `docs/TASKS.md` and do it exactly as "Rules for every task" says: branch from `main`, test first (the test must fail without the change), build, typecheck, lint and test locally, one PR, merge only when every required check is green.
4. Update `docs/TASKS.md` and append a dated entry to `docs/AGENT_LOG.md` in the same PR.
5. Take the next free Ready task. Stop when the queue is empty or you are blocked.

Never start anything under "Waiting on the owner" or "Needs the owner's PC". If "Ready now" is empty, say so and stop. $ARGUMENTS
