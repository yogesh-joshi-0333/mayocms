> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Plugin Architecture & Hook Engine (plugin-engine.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Plugin Engine** provides the extensibility core of Mayo, mirroring the function of WordPress's `add_action` and `add_filter` systems in modern TypeScript. It discovers plugins inside the `/plugins/` directory, validates manifests (`plugin.json`), manages plugin lifecycles (activate, deactivate), and executes lifecycle hooks safely without risking process stability.

## 2. Functional Requirements
* **FR-PLUGIN-001**: Event bus providing `hooks.on(action, handler)` and `filters.apply(filter, value)`.
* **FR-PLUGIN-002**: Dynamic plugin discovery and manifest loading from `/plugins/`.

## 3. Technology Dependencies
* Node.js Event Bus & Promise Pipeline
* Zod (Plugin manifest validation)
* Drizzle ORM (Plugin state persistence in `plugins` table)

## 4. Directory Structure
```
src/server/
├── services/plugins/
│   ├── plugin-engine.ts            # Central singleton managing hooks and filters
│   ├── plugin-loader.ts            # Scans /plugins/ directory & mounts active plugins
│   ├── hook-queue.ts               # Priority-based handler execution queue
│   └── manifest-schema.ts          # Zod schema for plugin.json validation
plugins/                            # User and core plugins directory
└── form-builder/                   # Example official bundled plugin
    ├── plugin.json
    ├── index.ts
    └── admin/
```

## 5. Plugin Manifest Specification (`plugin.json`)
```json
{
  "slug": "form-builder",
  "name": "Visual Form Builder",
  "version": "1.0.0",
  "description": "Create custom drag-and-drop forms and collect responses.",
  "author": "mayo Core Team",
  "main": "index.ts",
  "minCoreVersion": "1.0.0",
  "permissions": ["db:schema", "admin:menu"]
}
```

## 6. Hook & Filter API Contracts
```typescript
export interface HookHandler {
  (payload?: unknown): Promise<void> | void;
}

export interface FilterHandler<T = unknown> {
  (value: T, context?: unknown): Promise<T> | T;
}

export class PluginEngine {
  addAction(action: string, handler: HookHandler, priority = 10): void;
  doAction(action: string, payload?: unknown): Promise<void>;
  addFilter<T>(filter: string, handler: FilterHandler<T>, priority = 10): void;
  applyFilters<T>(filter: string, initialValue: T, context?: unknown): Promise<T>;
}
```

## 7. Error Isolation & Fault Tolerance
* Every hook execution is wrapped in a `try/catch` boundary.
* If a plugin throws an uncaught error during an action (e.g., `afterPostPublish`), the core platform logs the error with severity `ERROR`, increments a failure counter for the plugin, and continues operation.

## 8. Testing Requirements & Tasks
* Unit tests for hook priority ordering (priority 5 executes before priority 10).
* Unit test verifying a failing plugin hook does not break core post publishing.
* **Related Tasks**: [TASK-601](../implementation/phases.md#task-601), [TASK-602](../implementation/phases.md#task-602).
