> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Content & Block Editor (content-and-block-editor.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Content & Block Editor** module provides a modern, headless Notion/Medium-style visual block editing experience for content creators. It produces structured JSON Block Trees via **TipTap**, validates and sanitizes content blocks server-side, manages draft/publish/archive workflows, and records full revision histories for rollback.

## 2. Functional Requirements
* **FR-EDIT-001**: Notion-style slash commands and block tree JSON generation.
* **FR-EDIT-002**: Content publishing lifecycle (draft, published, scheduled) and revision rollback.

## 3. Technology Dependencies
* TipTap Core (`@tiptap/core`, `@tiptap/react`, `@tiptap/starter-kit`)
* Mayo allowlist sanitiser (`Mayo allowlist sanitiser` for HTML sanitization)
* Drizzle ORM (Post and revision persistence)

## 4. Directory Structure
```
src/
├── server/
│   ├── api/posts.ts                # /api/v1/posts CRUD endpoints
│   └── services/content/
│       ├── content-service.ts      # Post business logic & queries
│       ├── block-validator.ts      # JSON Block Tree schema verification
│       └── revision-manager.ts     # Snapshot creation & rollback
└── admin/
    └── editor/                     # TipTap React Editor implementation
        ├── BlockEditor.tsx         # Top-level editor canvas
        ├── SlashMenu.tsx           # Floating slash commands menu (/hero, /gallery)
        ├── BubbleBar.tsx           # Inline text formatting bar
        └── blocks/                 # Custom TipTap block extensions
            ├── HeroBlockView.tsx
            ├── CalloutBlockView.tsx
            └── GalleryBlockView.tsx
```

## 5. Block Tree Schema Structure
```json
[
  {
    "type": "hero",
    "attrs": {
      "headline": "Welcome to our platform",
      "subheading": "Fast, modern web publishing",
      "alignment": "center"
    }
  },
  {
    "type": "paragraph",
    "content": [
      { "type": "text", "text": "This is an introductory paragraph." }
    ]
  }
]
```

## 6. Data Ownership & Lifecycle
* **Ownership**: `posts`, `post_revisions`, and `post_meta` tables.
* **Lifecycle**: Posts start as `draft`, transition to `published` or `archived`. Each publication writes a read-only snapshot to `post_revisions`.

## 7. Security Considerations
* All TipTap HTML output is sanitized via Mayo allowlist sanitiser before saving to eliminate Stored XSS.
* JSON block schemas are validated to prevent prototype pollution or invalid node structures.

## 8. Testing Requirements & Tasks
* Unit tests for block tree validation and sanitization.
* Integration test for post draft -> publish -> revision creation -> revision rollback.
* **Related Tasks**: [TASK-401](../implementation/phases.md#task-401), [TASK-402](../implementation/phases.md#task-402).
