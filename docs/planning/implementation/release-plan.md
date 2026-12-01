# Release & Versioning Plan (release-plan.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document outlines the release criteria, semantic versioning strategy, upgrade mechanisms, and rollback protocols for Mayo.

---

## 1. Release Milestones

```
+-----------------------------------------------------------------------------------+
| v1.0.0-alpha.0 (Current)                                                          |
| Architecture, Engineering System & Quality Documentation Complete                 |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| v1.0.0-beta.1: Core Functional Prototype (Target: Phases 1–3)                     |
| * Functioning Express + Astro SSR runtime                                         |
| * 5-Minute Visual Setup Wizard & SQLite auto-creation                             |
| * White-label Admin Dashboard with RBAC & Custom Post Type creation               |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| v1.0.0-rc.1: Feature Complete Release Candidate (Target: Phases 4–5)              |
| * TipTap Visual Block Editor & Sharp WebP image processing                        |
| * Astro public theme delivering 95+ Google Lighthouse scores                      |
| * Full-text search and revision rollback                                          |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| v1.0.0-GA: General Availability Production Release (Target: Phase 6)              |
| * Plugin Hook & Filter Event Bus active                                           |
| * Form Builder Module bundled and functional                                      |
| * Complete documentation and deployment guides validated                          |
+-----------------------------------------------------------------------------------+
```

---

## 2. Release Readiness Quality Gates

A release candidate cannot advance to General Availability (GA) unless it passes all 5 quality gates:

1. **Gate 1 (Zero Critical Vulnerabilities)**: `npm audit` reports 0 high or critical vulnerabilities; all input endpoints pass Zod sanitization tests.
2. **Gate 2 (Automated Test Suite Pass)**: 100% of unit, integration, and E2E installer tests pass cleanly in the CI pipeline.
3. **Gate 3 (Core Web Vitals Guarantee)**: Public static pages score >= 95 on Performance, Accessibility, Best Practices, and SEO via Lighthouse CI.
4. **Gate 4 (Clean Setup Verification)**: A fresh clone executes `npm install && npm start` and completes the visual installer with zero manual intervention.
5. **Gate 5 (Zero Data Loss Migration)**: Running schema migrations preserves all existing user, post, and media records.

---

## 3. Rollback & Disaster Recovery Protocol

If a production defect is discovered post-deployment:
1. **Immediate Service Freeze**: Maintain the current process or switch Nginx reverse proxy to a static maintenance page (`/maintenance.html`).
2. **Database Snapshot Restore**: Restore SQLite database from the pre-deployment snapshot:
   ```bash
   cp data/backups/mayo-pre-deploy.db.bak data/mayo.db
   ```
3. **Application Rollback**: Revert git tag or switch container image to the previous stable release:
   ```bash
   git checkout tags/v1.0.0-previous
   npm install --production
   npm run build
   pm2 restart mayo
   ```
4. **Verification**: Verify `/api/v1/setup/health` reports status OK before re-enabling public traffic.
