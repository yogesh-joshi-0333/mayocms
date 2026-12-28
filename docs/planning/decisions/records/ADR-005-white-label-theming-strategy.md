> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# ADR-005: 100% White-Label Theming & Dynamic CSS Variables

**Status**: Accepted  
**Date**: 2026-11-25  
**Deciders**: Principal Product Architect, UI Lead  

---

## 1. Context & Problem Statement
Digital agencies, enterprises, and SaaS builders frequently demand the ability to strip away all platform vendor branding and present a clean, unbranded or custom-branded management dashboard to their clients. Hardcoding platform logos or requiring complex build steps to rebrand defeats this objective.

## 2. Decision
1. Implement a complete **White-Label Abstraction Layer**:
   * Brand name, logo, favicon, and copyright footer stored in `site_settings`.
   * The Admin SPA dynamically queries `/api/v1/settings` and mounts the custom logo and accent palette.
2. Deliver styling via **Dynamic CSS Variables**:
   * Astro layouts inject runtime CSS variables (`--color-primary`, `--font-body`) directly into the HTML `<head>`.
   * Allows live color and branding updates without triggering an Astro rebuild or server restart.

## 3. Consequences & Trade-offs
* **Positive**: 100% white-label out of the box; instant visual changes; maximum appeal to agencies and resellers.
* **Negative**: Slightly increases `<head>` payload size by ~200 bytes of inline CSS variables.
