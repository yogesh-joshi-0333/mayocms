> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Release & Versioning Plan (release-plan.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Package Version**: `0.1.0` (pre-release; no git tags published yet)  
**Last Updated**: 2026-12-01  

This document outlines the release criteria, semantic versioning strategy, upgrade mechanisms, and rollback protocols for Mayo.

---

## 1. Release Milestones

* **Current (`0.1.0` pre-release):** Not published to npm yet; users run from a git clone (`packages/core` and `packages/create-mayo` are both at `0.1.0`). No git version tags have been created yet.
* **Release automation:** `scripts/release.mjs` (`npm run release -- <version>`) bumps versions, updates `CHANGELOG.md` from `[Unreleased]`, commits, and creates a git tag when ready.
* **Future milestones:**
  * `0.1.0` — Initial public pre-release once P0 items in `framework-master-plan.md` are complete.
  * `1.0.0` — General availability once the framework MVC layer (F9–F12), PostgreSQL support (F11), and marketplace signing (B12) are complete.

---

## 2. Release Readiness Quality Gates

A release cannot advance unless it passes all quality gates:

1. **Gate 1 (Zero Critical/High Production Vulnerabilities)**: `npm audit --omit=dev --audit-level=critical` passes in CI; all input endpoints pass Zod validation.
2. **Gate 2 (Automated Test Suite Pass)**: 100% of unit, integration, and `e2e-install` tests pass on Linux, macOS, and Windows in CI, along with `npm run lint` (0 errors) and `npm run typecheck`.
3. **Gate 3 (Accessibility & Performance)**: Admin and default theme meet WCAG 2.2 AA contrast and label requirements.
4. **Gate 4 (Clean Setup Verification)**: `scripts/e2e-install.mjs` verifies `npm pack` → `create-mayo` → `npm install` → `/setup` → `/admin` on all 3 OSes.
5. **Gate 5 (Zero Data Loss Migration)**: Running schema migrations preserves all existing user, post, and media records (`migrations.lock.json`).

---

## 3. Rollback & Disaster Recovery Protocol

If a production defect is discovered post-deployment:
1. **Immediate Service Freeze**: Maintain the current process or switch Nginx reverse proxy to a static maintenance page (`/maintenance.html`).
2. **Database Snapshot Restore**: Restore SQLite database from a backup created via Admin → Tools → Backups or `npm run cli -- backup:restore <fileName>`.
3. **Application Rollback**: Revert to the previous release commit or tag, run `npm install --omit=dev && npm run build`, and restart the Node.js process.
4. **Verification**: Verify `/api/v1/health` reports status OK before re-enabling public traffic.
