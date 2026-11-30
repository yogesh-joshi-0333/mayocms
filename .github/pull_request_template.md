## What and why

<!-- One or two sentences. Link the master-plan ID (e.g. B4, C14) from docs/planning/implementation/framework-master-plan.md. -->

## How it was tested

- [ ] Added or updated a test that **fails without this change**
- [ ] `npm run lint`, `npm run build`, `npm run typecheck`, `npm test` pass locally
- [ ] Works on Windows, macOS and Linux (no hardcoded `/`, no shell-specific commands)

## Review checklist

- [ ] **Security:** no weaker CSP, sandbox, permission consent, validation or sanitisation; new endpoints have auth/permission checks and rate limits where public
- [ ] **Data:** new tables/columns use a **new** migration (old migrations untouched); `migrations.lock.json` updated
- [ ] **Dependencies:** no new npm packages without owner approval
- [ ] **Docs:** README / SECURITY.md / `.env.example` / AGENTS.md updated if behaviour or config changed; master-plan status updated
- [ ] **Log:** dated entry appended to `docs/AGENT_LOG.md` with a "Verified by" line
- [ ] **Commits:** authored by the owner only; no AI `Co-Authored-By` trailers
