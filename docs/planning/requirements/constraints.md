> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Project Constraints (constraints.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document articulates the technical, environmental, licensing, and operational constraints governing the architecture and implementation of Mayo.

---

## 1. Technical & Language Constraints

| Constraint ID | Category | Constraint Description | Justification & Consequence |
| :--- | :--- | :--- | :--- |
| **CON-TEC-001** | **Language Uniformity** | The entire system must be implemented in **100% pure JavaScript / TypeScript**. Absolutely no PHP, Python, Go, or Rust runtimes. | Guarantees single-ecosystem maintainability and unified developer workflows. |
| **CON-TEC-002** | **Single-Process Deployment** | The Express backend API and Astro SSR frontend must execute within a **single Node.js operating system process**. | Eliminates the need for multiple terminal instances, complex Docker Compose clusters, or internal reverse proxies for baseline operation. |
| **CON-TEC-003** | **Zero External Database Mandate** | The application must function out of the box with **embedded SQLite** (`better-sqlite3`) without requiring external database server installation (e.g., MySQL or PostgreSQL). | Replicates the frictionless WordPress install experience; eliminates the primary barrier for non-technical users. |
| **CON-TEC-004** | **Node.js LTS Requirement** | Minimum supported Node.js version is **20.18.0 LTS**. Deprecated Node APIs must not be utilized. | Ensures long-term runtime security, native fetch support, and ES module compatibility. |

---

## 2. Infrastructure & Hosting Constraints

| Constraint ID | Category | Constraint Description |
| :--- | :--- | :--- |
| **CON-INF-001** | **Minimum Hardware Footprint** | Must run comfortably on a low-end VPS: **1 vCPU, 1 GB RAM, 10 GB SSD**. |
| **CON-INF-002** | **File System Persistence** | The hosting environment must support a persistent local disk volume for the SQLite database file (`data/`) and uploaded media assets (`uploads/`). |
| **CON-INF-003** | **Port Binding** | The system must bind to a single standard environment port (`PORT`, default: `4444`). |

---

## 3. Licensing & Commercial Constraints

| Constraint ID | Category | Constraint Description |
| :--- | :--- | :--- |
| **CON-LIC-001** | **Open Source Permissive License** | The core platform must be licensed under the **MIT License**. |
| **CON-LIC-002** | **White-Label Rights** | The license and platform design must explicitly permit white-labeling, rebranding, and commercial resale by agencies and developers without proprietary attribution mandates. |
| **CON-LIC-003** | **Dependency License Compliance** | All third-party npm packages must be MIT, Apache 2.0, or BSD licensed. No GPL or AGPL dependencies may be introduced into the core platform to preserve commercial flexibility. |
