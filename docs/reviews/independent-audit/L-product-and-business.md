# Area L: Product, Business & Licensing Comparison

## 1. Honest Comparison with Alternatives

| Capability | Mayo (v0.1.0 beta) | WordPress | Payload CMS | Strapi | Directus | Ghost | EmDash |
|---|---|---|---|---|---|---|---|
| **Setup & Zero-Config DB** | Strong (SQLite + 5-step wizard) | PHP + MySQL | Node + Mongo/PG | Node + SQLite/PG/MySQL | Node + SQLite/PG/MySQL | Node + MySQL/SQLite | Astro + Edge/SQLite |
| **Plugin Security** | **Best-in-class** (`--permission` child process + consent) | Unsandboxed PHP | In-process TS | In-process JS/TS | In-process / sandboxed extensions | Webhooks / integrations | Astro/Edge |
| **Scale (100k–1M rows)** | **Weak** (sync SQLite freezes event loop, missing indexes, N+1) | Proven (with object cache + MySQL) | Strong (indexes, PG/Mongo) | Good (Knex/PG) | Strong (SQL-native) | Strong (MySQL + Ghost cache) | Edge-cached |
| **Framework / Custom Apps** | **Early** (read-only `ctx.models`, 15s CLI) | Mature hooks/CPTs | **Best-in-class** (code-first TS, hooks, local API) | Good (plugin/API builder) | Strong (instant SQL API + Flows) | Narrow (publishing only) | Early |
| **E-Commerce / SaaS** | Foundation only (Stripe checkout) | WooCommerce ecosystem | Custom / templates | Custom | Custom | Memberships/subscriptions | Custom |
| **Deployment / Hosting** | **Missing** (Node 26 + native addons, no Docker) | Ubiquitous | Docker / Vercel / Node | Docker / Cloud | Docker / Cloud | Docker / Ghost(Pro) | Cloudflare / Node |

---

## 2. Why a Developer Would NOT Choose Mayo Today

1. **Node 26.13+ + native C++ addons (`better-sqlite3`, `argon2`, `sharp`) with no Docker image:** Most PaaS providers, shared hosts, and corporate environments run Node 20/22 LTS. Requiring Node 26.13+ plus native compilation blocks easy adoption.
2. **Not published to npm yet (`mayocms` / `create-mayo`):** Developers must `git clone` the monorepo rather than `npm create mayo@latest`.
3. **15–18s CLI commands & no plugin test harness:** Slow feedback loop for day-to-day development.
4. **Read-only `ctx.models` in controllers & limited plugin `res` API:** Developers building custom business logic hit walls quickly and must fall back to core internals or raw SQL.
5. **Unproven at scale:** 6–31s latencies at 1M posts on SQLite and unverified PG/MySQL parity under load.
6. **Marketplace ecosystem doesn't exist yet:** Zero third-party ecosystem; developers choosing a CMS for e-commerce or ERP must build everything from scratch.

---

## 3. Licensing Risks (`CONFIRMED`)

- **Core (`packages/core`, `packages/create-mayo`):** MIT License — permissive and clean.
- **Commercial themes (`premium-themes/`):** `premium-themes/LICENSE-COMMERCIAL` (non-MIT) lives in the same public GitHub repository (`yogesh-joshi-0333/mayocms`). While legally valid if clearly separated, having commercial-licensed source code inside a public MIT repo creates ambiguity for forks/contributors unless clearly excluded in root `LICENSE` and contributor CLA/guidelines.
- **Third-party dependencies:** `grapesjs` (BSD-3-Clause), `better-sqlite3` (MIT), `sharp` (Apache-2.0), `argon2` (MIT), `astro` (MIT), `express` (MIT), `drizzle-orm` (Apache-2.0) — all compatible with MIT core.
- **WordPress parity risk:** `wp-v2.ts` and `AGENT_LOG.md` explicitly note clean-room reimplementation to avoid GPL contamination. Ensure no GPL WordPress code or trademarks ("WordPress" / plugin names) are copied into core or marketplace listings.
