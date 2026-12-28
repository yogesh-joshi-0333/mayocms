> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# ADR-004: Hook-Based Plugin Architecture

**Status**: Accepted  
**Date**: 2026-11-25  
**Deciders**: Principal Architect, Security Lead  

---

## 1. Context & Problem Statement
WordPress achieved dominance largely due to its hook and filter system (`add_action`, `add_filter`), which allows developers to extend core functionality without altering core files. We need an equivalent system in pure TypeScript/JavaScript that preserves performance and prevents plugin crashes from taking down the core application.

## 2. Decision
Implement an in-memory **Hook & Filter Event Bus (`PluginEngine`)**:
* **Actions (`doAction`)**: Execute side-effects (logging, emails, webhooks) with priority queues.
* **Filters (`applyFilters`)**: Pass values through sequential transformers (e.g., SEO metadata mutation, content filtering).
* Wrap all hook invocations in isolated `try/catch` error boundaries.

## 3. Alternatives Considered
1. **Node.js Native `EventEmitter`**:
   * *Rejected*: Native `EventEmitter` does not support asynchronous sequential filter waterfalls (`applyFilters`).
2. **Hard Isolation in VM2 / Worker Threads**:
   * *Rejected for MVP*: Adds high serialization latency and complex shared-memory overhead; deferred to Phase 6 for untrusted third-party code.

## 4. Consequences & Trade-offs
* **Positive**: Familiar to WordPress developers; clean extensibility; zero external message queue dependencies.
* **Negative**: A synchronous blocking loop inside a poorly written plugin could delay event loop execution.
