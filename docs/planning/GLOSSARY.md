> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../AGENTS.md), [docs/TASKS.md](../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Canonical Project Glossary (GLOSSARY.md)

**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines canonical domain terminology for the Mayo platform. All requirements, architecture documents, code symbols, database schemas, and API contracts must use these terms consistently.

---

### Core Platform Terms

| Term | Canonical Definition | Non-Canonical / Avoided Synonyms |
| :--- | :--- | :--- |
| **mayo** | The complete platform containing the Express server, Admin dashboard, and Astro public site. | "The script", "The tool", "The app" |
| **Unified Runtime** | A single Node.js process executing both Express.js and Astro SSR middleware on the same port. | Monolith, Multi-server cluster |
| **Visual Installer** | The self-guided 5-minute visual web wizard accessed at `/setup` to initialize a fresh site. | Setup wizard, Installation script |
| **Installed Lock** | A persistence indicator (`data/installed.lock` or database flag) signaling the site is configured. | Config lock, Setup flag |
| **White-Labeling** | Total decoupling of vendor branding, enabling custom logos, titles, colors, and author attributions. | Rebranding, Reskinning |
| **Admin Dashboard** | The administrative single-page application hosted at `/admin` for content and platform management. | `wp-admin`, Backoffice, Control panel |

---

### Content & Data Modeling Terms

| Term | Canonical Definition | Non-Canonical / Avoided Synonyms |
| :--- | :--- | :--- |
| **Post Type** | A distinct content classification (e.g., `post`, `page`, `portfolio`, `product`). | Entity, Document type, Content type |
| **Post** | An individual record belonging to a specific Post Type, having a title, slug, content, and status. | Article, Entry, Page item |
| **Custom Field** | An arbitrary metadata field (e.g., `text`, `number`, `image`, `boolean`) attached to a Post Type. | Meta field, Attribute, ACF field |
| **Taxonomy** | A hierarchical or flat categorization system (e.g., `category`, `tag`) assigned to Post Types. | Classifier, Grouping |
| **Term** | An individual entry within a Taxonomy (e.g., "Technology" under the Category taxonomy). | Tag item, Bucket |
| **Block** | A modular unit of structured content produced by TipTap (e.g., paragraph, heading, hero, gallery). | Widget, Gutenberg item, Section |
| **Block Tree** | The complete structured JSON tree representing a post's content. | Content JSON, Document AST |

---

### Extensibility & Runtime Terms

| Term | Canonical Definition | Non-Canonical / Avoided Synonyms |
| :--- | :--- | :--- |
| **Plugin** | A self-contained directory under `plugins/` exporting an `index.ts` manifest, hooks, and assets. | Extension, Addon, Module |
| **Hook** | An event bus mechanism allowing plugins to execute side-effects at designated lifecycle points (`action`). | Event listener, Trigger |
| **Filter** | An event bus mechanism allowing plugins to intercept, mutate, and return a value (`filter`). | Middleware, Interceptor |
| **Island** | An interactive client-side UI component (React/Preact) hydrated selectively on an otherwise static Astro page. | Micro-frontend, Dynamic widget |
| **Theme** | A collection of Astro layouts, page templates, and block components that define the public site design. | Template pack, Skin |
| **Media Asset** | A file uploaded to the CMS, tracked in the database, and stored locally or on cloud object storage. | Attachment, File, Image |
