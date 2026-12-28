> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Product Requirements Document (PRD.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  
**Document Owner**: Principal Product Architect  

---

## 1. Problem Statement

WordPress powers over 40% of the world's websites because of its non-technical accessibility: a 5-minute visual installer, an intuitive admin dashboard, customizable post types, and a vast plugin ecosystem. However, modern businesses and developers are severely burdened by WordPress's underlying 20-year-old architecture:
* **Fragile PHP/MySQL Stack**: High hosting and maintenance costs, frequent security vulnerabilities from unvetted PHP code, and slow page generation that damages SEO and user conversion.
* **Complex Developer Tooling**: Modern developers prefer JavaScript and TypeScript, but headless WordPress setups require maintaining two completely separate hosting environments (a slow PHP backend and a detached Node/Next.js frontend).
* **Vendor & Framework Lock-in**: Existing open-source CMS alternatives are either too technical (requiring code configuration for basic schema changes) or lack visual out-of-the-box installation for non-developers.

---

## 2. Product Vision & Proposed Solution

Mayo is designed to be the modern, pure JavaScript successor to WordPress. It provides:
1. **The WordPress Experience for Non-Developers**: Download, run one command, and complete setup entirely through a beautiful visual web interface.
2. **The Astro Experience for Site Visitors**: Blazing fast, zero-JS-by-default static/SSR rendering with 95+ Core Web Vitals scores.
3. **The TypeScript Experience for Developers**: A clean Express.js backend, Drizzle ORM, TipTap modular blocks, and a familiar event-hook architecture.
4. **100% White-Label Capability**: Complete control over branding, logos, color schemes, and credits, making it the perfect platform for agencies, enterprises, and individual creators.

---

## 3. Business Goals & Success Metrics

| Goal ID | Objective | Measurable Success Metric |
| :--- | :--- | :--- |
| **BG-01** | **Frictionless Setup** | A non-technical user can install and launch a complete website in under 5 minutes without writing a single line of code or editing an environment file. |
| **BG-02** | **World-Class Public Web Performance** | Public pages achieve >= 95 Google Lighthouse performance, accessibility, best practices, and SEO scores. |
| **BG-03** | **Zero Database Dependency Friction** | 100% of standard installations run on local SQLite with zero external database server setup required. |
| **BG-04** | **Extensible Ecosystem** | Developers can create modular plugins that hook into backend APIs and inject Astro frontend components in under 50 lines of TypeScript. |
| **BG-05** | **Security Baseline** | Zero SQL injection vulnerabilities, full XSS protection via Mayo allowlist sanitiser, and strict CSRF/session protections out of the box. |

---

## 4. Non-Goals (Out of Scope for Initial Releases)

* **NG-01: Direct PHP Compatibility**: No emulation or execution of legacy WordPress PHP themes or plugins.
* **NG-02: Native Mobile Applications**: Focus is strictly on responsive web applications and PWA capabilities.
* **NG-03: Multi-Server Microservice Architecture**: The core platform is intentionally architected as a single unified process for simplicity and zero-ops hosting.
* **NG-04: Proprietary Cloud Lock-In**: The platform must never mandate proprietary cloud SaaS for core features (such as image hosting, search, or authentication).

---

## 5. Target Users & Personas

### Persona A: Elena, Digital Agency Owner (White-Label Operator)
* **Goal**: Deliver fast, custom client websites with an easy-to-use admin panel branded under her agency's name.
* **Pain Points**: WordPress maintenance contracts are eaten up by broken plugin updates and security incidents; headless CMS solutions are too confusing for clients.
* **Needs**: Instant white-label re-theming, reliable visual editing, zero-maintenance local hosting.

### Persona B: Marcus, Content Marketing Director (Editor)
* **Goal**: Draft, review, and publish blog articles, landing pages, and lead-generation forms.
* **Pain Points**: Gutenberg is clunky and slow; traditional static site generators require Git commits and Markdown syntax.
* **Needs**: Medium/Notion-style visual block editing, drag-and-drop media uploads, instant live preview.

### Persona C: Dev, Full-Stack TypeScript Developer (Extender)
* **Goal**: Build custom features (event calendars, real estate listings, custom member portals) for clients.
* **Pain Points**: Hates writing PHP; struggles with headless WP caching and synchronization.
* **Needs**: Pure TypeScript codebase, Drizzle ORM schema flexibility, Astro components, clean REST APIs.

---

## 6. High-Level Feature Roadmap

```
+-----------------------------------------------------------------------------------+
| Release 1.0.0-MVP: Foundation, Visual Installer & Content Core                    |
| * Unified Express + Astro Runtime                                                 |
| * 5-Minute Visual Setup Wizard (/setup)                                           |
| * Session RBAC Auth & White-Label Admin Dashboard (/admin)                        |
| * Dynamic Post Types & Custom Fields (ACF Engine)                                 |
| * TipTap Visual Block Editor & Media Library Pipeline                             |
| * Astro Theme System with Instant Live Rendering                                  |
| * Plugin Hook Bus & Form Builder Module                                           |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| Release 1.1.0: E-Commerce & Membership Expansion                                  |
| * Stripe Headless Checkout & Product Post Types                                   |
| * User Registration, Member Dashboards & Content Restriction Paywalls             |
| * Full-text SQLite FTS5 Search & Automated Nightly Backups                        |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| Release 1.2.0: Community & Ecosystem Modules                                      |
| * Appointment & Booking Engine (Cal-style)                                        |
| * Visual Form Builder Multi-step Automation & Webhooks                            |
| * One-Click Community Plugin Marketplace                                          |
+-----------------------------------------------------------------------------------+
```

---

## 7. Dependencies & Environmental Constraints

* **Node.js**: Minimum version `20.18.0 LTS`.
* **Platform Support**: Linux (Ubuntu/Debian, Alpine Docker), macOS, Windows Server.
* **File System**: Write access to project directory for SQLite database storage and media uploads.
* **Networking**: Single configurable HTTP/HTTPS port (default: `4444`).
