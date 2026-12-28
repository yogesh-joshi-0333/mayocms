> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../../AGENTS.md), [docs/TASKS.md](../../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# ADR-003: TipTap Block-Based Content Schema

**Status**: Accepted  
**Date**: 2026-11-25  
**Deciders**: Frontend Lead, Principal Architect  

---

## 1. Context & Problem Statement
Legacy WordPress stores content as monolithic HTML strings interspersed with Gutenberg comment tags (`<!-- wp:paragraph -->`). This format is fragile, difficult to parse programmatically, and prone to formatting bugs. We require a modern, structured format that can be easily validated, edited, transformed, and mapped to native Astro components.

## 2. Decision
Adopt **TipTap Core & Extensions** (built on ProseMirror) as the visual content editor, storing content as a structured **JSON Block Tree** in the database (`content_blocks`).

## 3. Alternatives Considered
1. **Raw HTML (TinyMCE / CKEditor)**:
   * *Rejected*: Fragile, insecure, hard to map to modular Astro components.
2. **Markdown / MDX Only**:
   * *Rejected*: Too technical for non-developer content editors who require a WYSIWYG experience.
3. **EditorJS**:
   * *Rejected*: Less extensible and less active ecosystem compared to TipTap / ProseMirror.

## 4. Consequences & Trade-offs
* **Positive**: Clean, type-safe JSON output; easy to map to Astro components (`<HeroBlock />`, `<GalleryBlock />`); clean migration and transformation capabilities.
* **Negative**: Requires custom serializer when importing raw legacy HTML from external sources.
