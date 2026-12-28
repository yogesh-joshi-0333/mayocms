> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Theme & Astro Renderer (theme-and-astro-renderer.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Theme & Astro Renderer** delivers the public frontend of Mayo. It executes within the Express application as SSR middleware via `@astrojs/node`, dynamically queries published posts, maps TipTap Block Trees to native Astro block components, and outputs pure HTML with 0 KB client JavaScript for static content.

## 2. Functional Requirements
* **FR-THEME-001**: Dynamic page rendering via Astro SSR catch-all route (`/[...slug].astro`).
* **FR-THEME-002**: White-label theme styling with live CSS variable injection from site settings.

## 3. Technology Dependencies
* Astro (`4.16+` / `5.x`)
* `@astrojs/node`
* Tailwind CSS (Theme styles)
* React / Preact (Selective client islands)

## 4. Directory Structure
```
src/client/
├── pages/
│   ├── index.astro                 # Public home page
│   └── [...slug].astro             # Dynamic catch-all router for published posts
├── layouts/
│   ├── BaseLayout.astro            # Core HTML shell (head, SEO, theme CSS vars)
│   ├── Header.astro                # Site navigation & white-label logo
│   └── Footer.astro                # Site footer & copyright notice
├── components/
│   ├── SEO.astro                   # OpenGraph, Twitter card & JSON-LD tags
│   └── blocks/                     # Native Astro Block Renderers
│       ├── HeroBlock.astro
│       ├── HeadingBlock.astro
│       ├── ParagraphBlock.astro
│       ├── QuoteBlock.astro
│       ├── GalleryBlock.astro
│       └── FormBlock.astro         # Interactive island for forms
└── themes/
    └── default/                    # Standard white-label starter theme
```

## 5. Block Mapping Logic (`[...slug].astro`)
```astro
---
import BaseLayout from '../layouts/BaseLayout.astro';
import HeroBlock from '../components/blocks/HeroBlock.astro';
import ParagraphBlock from '../components/blocks/ParagraphBlock.astro';
import HeadingBlock from '../components/blocks/HeadingBlock.astro';
import { contentService } from '../../server/services/content/content-service.js';

const { slug } = Astro.params;
const post = await contentService.getPostBySlug('post', slug || 'home');

if (!post) {
  return Astro.redirect('/404');
}
---

<BaseLayout title={post.title} seo={post.seo}>
  <article class="prose max-w-4xl mx-auto px-4 py-8">
    {post.contentBlocks.map((block) => {
      switch (block.type) {
        case 'hero': return <HeroBlock attrs={block.attrs} />;
        case 'heading': return <HeadingBlock attrs={block.attrs} content={block.content} />;
        case 'paragraph': return <ParagraphBlock content={block.content} />;
        default: return null;
      }
    })}
  </article>
</BaseLayout>
```

## 6. Performance Guarantees
* **Zero Client JS**: Public pages without interactive widgets contain no `<script>` bundles.
* **Lighthouse Target**: 95+ score on Performance, Accessibility, Best Practices, and SEO.

## 7. Testing Requirements & Tasks
* Integration test confirming Astro SSR routes render valid HTML with correct title and blocks.
* Lighthouse CI automated audit asserting 0 KB JavaScript on static article pages.
* **Related Tasks**: [TASK-501](../implementation/phases.md#task-501), [TASK-502](../implementation/phases.md#task-502), [TASK-503](../implementation/phases.md#task-503).
