# Workflow Guide: Plugin Developer (plugin-developer.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Actor Profile & Responsibilities
The **Plugin Developer** extends the Mayo ecosystem by building reusable modular extensions that hook into backend lifecycles, inject custom admin settings panels, and register public Astro frontend components without modifying core codebase files.

---

## 2. Plugin Development Lifecycle

```
[ Step 1: Scaffold Directory in plugins/<plugin-slug>/ ]
                           |
                           v
[ Step 2: Author plugin.json Manifest (Metadata & Permissions) ]
                           |
                           v
[ Step 3: Implement index.ts (Register Hooks & Filters) ]
                           |
                           v
[ Step 4: Export Astro Frontend Components in components/ ]
                           |
                           v
[ Step 5: Test & Distribute as Git repository or npm package ]
```

---

## 3. Step-by-Step Plugin Creation Tutorial

### Step 1: Manifest Definition (`plugins/reading-time/plugin.json`)
```json
{
  "slug": "reading-time",
  "name": "Estimated Reading Time",
  "version": "1.0.0",
  "description": "Calculates and prepends estimated reading time to blog posts.",
  "author": "Third Party Developer",
  "main": "index.ts",
  "minCoreVersion": "1.0.0"
}
```

### Step 2: Hook Registration (`plugins/reading-time/index.ts`)
```typescript
import { PluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

export default function register(engine: PluginEngine) {
  // Hook into post content before rendering
  engine.addFilter('filterPostContent', (content, context) => {
    const wordCount = JSON.stringify(content).split(/\s+/).length;
    const minutes = Math.ceil(wordCount / 200);

    // Prepend reading time banner block
    const bannerBlock = {
      type: 'callout',
      attrs: { icon: 'clock', text: `Estimated read: ${minutes} min` }
    };

    return [bannerBlock, ...content];
  });
}
```

---

## 4. Golden Rules for Plugin Authors
1. **Never mutate core tables directly**: Always use Drizzle migrations or custom plugin-scoped tables.
2. **Handle errors defensively**: Wrap asynchronous operations in `try/catch` blocks.
3. **Keep Astro components zero-JS**: Avoid unnecessary client framework scripts in public theme blocks unless client interactivity is explicitly required.
