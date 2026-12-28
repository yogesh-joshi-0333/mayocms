> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# ADR-001: Unified Single-Process Express + Astro SSR Runtime

**Status**: Accepted  
**Date**: 2026-11-25  
**Deciders**: Principal Software Architect, Full-Stack Lead  

---

## 1. Context & Problem Statement
Traditional headless architectures require running two separate web services: an API backend (e.g., Express or Strapi) and a frontend rendering server (e.g., Next.js or Astro). For non-technical users and agencies seeking a drop-in replacement for WordPress, managing multiple ports, cross-service reverse proxies, and dual-server deployments creates extreme operational friction.

## 2. Decision
Deploy Express.js and Astro together as a **single unified Node.js process** using `@astrojs/node` in `middleware` mode:
* Express listens on the primary port (e.g., `4444`).
* Express handles `/setup/*`, `/admin/*`, and `/api/v1/*`.
* All unhandled incoming HTTP requests pass directly into `astroMiddleware(req, res, next)`.

## 3. Alternatives Considered
1. **Separated Sub-Processes with Reverse Proxy**: Running Express on port 3001 and Astro on port 4444 via Docker Compose.
   * *Rejected*: Defeats the requirement for a simple single-command visual install (`npm install && npm start`).
2. **Pure Express with Template Engine (EJS/Handlebars)**:
   * *Rejected*: Lacks modern component ergonomics, Islands architecture, and the blazing performance optimizations of Astro.

## 4. Consequences & Trade-offs
* **Positive**: Single command execution; zero port configuration; in-memory data fetching between Astro and database services (zero loopback HTTP latency).
* **Negative**: Both frontend and backend share the same Node.js event loop; high CPU tasks in image processing or SSR could impact API responsiveness if not properly throttled.
