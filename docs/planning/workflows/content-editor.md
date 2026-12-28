> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Workflow Guide: Content Editor & Author (content-editor.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Actor Profile & Responsibilities
The **Content Editor** is responsible for day-to-day publishing operations: drafting articles, composing rich block layouts using the TipTap editor, uploading and categorizing media assets, managing SEO metadata, and scheduling or rolling back revisions.

## 2. Permissions Assigned
* `posts:create`, `posts:read`, `posts:edit`, `posts:publish`, `posts:delete`
* `media:upload`, `media:read`, `media:delete`
* `taxonomies:manage` (Categories & Tags)

---

## 3. Core Operational Workflows

### 3.1 Article Drafting & Block Composition
```
[ Step 1: Navigate to /admin/posts/new ]
                       |
                       v
[ Step 2: Enter Post Title (Auto-generates URL Slug) ]
                       |
                       v
[ Step 3: Type "/" to trigger TipTap Slash Menu ]
                       |
                       v
[ Step 4: Insert Blocks: Hero, Paragraph, Image Gallery, Quote ]
                       |
                       v
[ Step 5: Fill in SEO Metadata (Meta Title, Description, OG Image) ]
                       |
                       v
[ Step 6: Click "Save Draft" or "Publish Now" ]
```

### 3.2 Media Insertion into Posts
1. Inside the TipTap editor canvas, type `/image` or click the image toolbar button.
2. The **Media Library Modal** opens over the canvas.
3. Choose an existing photo from the gallery or drag-and-drop a new photo directly into the modal.
4. Input descriptive **ALT Text** for accessibility and SEO.
5. Click **Insert Asset** — the image is inserted into the block layout with responsive WebP variants automatically linked.

### 3.3 Post Revision Rollback Workflow
1. Open an existing published post in `/admin/posts/:id/edit`.
2. Click the **Revisions** tab in the right-hand inspector panel.
3. Browse past timestamps and preview previous versions side-by-side.
4. Click **Restore This Revision** — the editor canvas restores the selected historical block tree and creates a new published version.

---

## 4. Edge Cases & Failure Scenarios
* **Accidental Browser Tab Closure**: TipTap automatically caches the active draft block tree in browser `localStorage` every 10 seconds. Upon reopening the editor, an "Unsaved draft detected — Restore?" alert appears.
* **Slug Collisions**: If an editor inputs a title whose slug matches an existing post (e.g., `getting-started`), the system automatically appends an incremented suffix (`getting-started-2`).
