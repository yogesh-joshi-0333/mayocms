> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Non-Functional Requirements Specification (non-functional-requirements.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document outlines all non-functional requirements (NFRs) for Mayo. Each specification defines measurable targets, thresholds, verification methods, and operational boundaries.

---

## 1. Performance & Latency (NFR-PERF)

| Metric ID | Description | Target Threshold | Hard Limit | Verification Method |
| :--- | :--- | :---: | :---: | :--- |
| **NFR-PERF-001** | **Time to First Byte (TTFB)** on cached public SSR pages | `< 80 ms` | `< 150 ms` | Automated k6 load benchmark against cached routes |
| **NFR-PERF-002** | **TTFB on Uncached Dynamic Post Pages** | `< 120 ms` | `< 250 ms` | Cold-cache response test on standard VPS (2 vCPU, 4GB RAM) |
| **NFR-PERF-003** | **Core Web Vitals — Largest Contentful Paint (LCP)** | `< 1.2 s` | `< 2.0 s` | Lighthouse CI audit on mobile profile |
| **NFR-PERF-004** | **Core Web Vitals — Cumulative Layout Shift (CLS)** | `0.00` | `< 0.05` | Lighthouse CI audit |
| **NFR-PERF-005** | **Core Web Vitals — Total Blocking Time (TBT)** | `< 50 ms` | `< 150 ms` | Lighthouse CI audit asserting zero unnecessary client JS |
| **NFR-PERF-006** | **Admin API Endpoint Latency (p95)** | `< 50 ms` | `< 100 ms` | Supertest benchmark across all `/api/v1/*` routes |
| **NFR-PERF-007** | **SQLite Query Execution Time (p99)** | `< 5 ms` | `< 15 ms` | Drizzle query logger profiling under 500 concurrent read connections |

---

## 2. Scalability & Concurrency (NFR-SCAL)

| Metric ID | Metric | Target Target | Operational Limit |
| :--- | :--- | :---: | :---: |
| **NFR-SCAL-001** | **Concurrent Read Throughput (Public Pages)** | `>= 1,200 req/sec` | `> 500 req/sec` on single VPS instance |
| **NFR-SCAL-002** | **Concurrent Write Throughput (Comments / Forms)** | `>= 150 writes/sec` | `> 50 writes/sec` utilizing SQLite WAL mode |
| **NFR-SCAL-003** | **Maximum Stored Posts Capacity** | `>= 500,000 posts` | Query latency remains < 15ms with indexed slugs |
| **NFR-SCAL-004** | **Media Library Capacity** | `>= 100,000 assets` | Sub-directory sharding `uploads/YYYY/MM/` maintains fast file lookups |

---

## 3. Reliability & Availability (NFR-REL)

* **NFR-REL-001: Availability**: Target of 99.9% uptime when deployed on single-server VPS with process manager (systemd or PM2).
* **NFR-REL-002: SQLite Crash Recovery**: SQLite database must operate in Write-Ahead Logging (`PRAGMA journal_mode=WAL;`) with synchronous normal (`PRAGMA synchronous=NORMAL;`), ensuring complete database integrity and zero corruption upon abrupt power loss or process termination.
* **NFR-REL-003: Graceful Server Shutdown**: When `SIGTERM` or `SIGINT` is received, the Express server must stop accepting new connections, wait up to 10 seconds for active HTTP requests and database write transactions to complete, and safely close the SQLite database handle.
* **NFR-REL-004: Self-Healing Connections**: Database driver must detect file lock timeouts (`busy_timeout = 5000ms`) and retry transient lock contentions before failing.

---

## 4. Security & Compliance (NFR-SEC)

* **NFR-SEC-001: Zero Direct SQL Injection**: All queries must pass through Drizzle ORM parameterized prepared statements. Raw concatenated SQL strings are strictly prohibited.
* **NFR-SEC-002: Zero Stored XSS**: All user-authored HTML and TipTap block outputs must be sanitized using Mayo allowlist sanitiser before being stored or rendered to public visitors.
* **NFR-SEC-003: Authentication & Password Security**:
  * Passwords hashed using Argon2id with recommended OWASP parameters (minimum memory 64MB, iterations 3, parallelism 1).
  * Rate limiting enforced on `/api/v1/auth/login`: Maximum 5 failed attempts per IP address per 15-minute window before triggering a 15-minute lockout.
* **NFR-SEC-004: Secure Cookie Policy**: Session cookies must have flags `HttpOnly`, `SameSite=Lax`, `Path=/`, and conditional `Secure` (mandatory when `NODE_ENV=production`).
* **NFR-SEC-005: File Upload Isolation**: Uploaded files must never be executable. The uploads directory must be served with `Content-Disposition: inline` and strict `Content-Type` validation, rejecting any execution of server-side code.

---

## 5. Usability & Accessibility (NFR-USE)

* **NFR-USE-001: WCAG 2.1 AA Compliance**: Both public default themes and the Admin Dashboard must satisfy WCAG 2.1 Level AA accessibility standards, including keyboard navigation, visible focus rings, and high contrast ratios (minimum 4.5:1 for normal text).
* **NFR-USE-002: Responsive Viewport Support**: The Admin Dashboard and Visual Installer must be fully functional on mobile devices (minimum width 320px) up to ultra-wide displays (4K).
* **NFR-USE-003: Zero-Config Experience**: The first-time user must be able to start the application with `npm start` and see the visual installer without needing to copy `.env.example` or install a database server.

---

## 6. Maintainability & Code Quality (NFR-MAINT)

* **NFR-MAINT-001: Strict TypeScript Compilation**: All server and client code must compile under `"strict": true` with zero `any` types permitted in core interfaces.
* **NFR-MAINT-002: Automated Test Coverage**: Minimum 85% branch coverage for authentication, permissions, and custom post type schema services.
* **NFR-MAINT-003: Monolithic Cohesion**: All code lives in a single, well-organized repository without fragmented sub-modules, enabling simple Git clone deployment.
