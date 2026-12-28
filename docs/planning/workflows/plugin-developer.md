> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Workflow Guide: Plugin Developer (plugin-developer.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md) and the live contract is in [extension-api.md](../../extension-api.md). When they disagree, the master plan and `extension-api.md` win.

**Project Name**: Mayo  
**Document Version**: 0.1.0  
**Last Updated**: 2026-12-01  

---

## 1. Actor Profile & Responsibilities
The **Plugin Developer** extends the Mayo ecosystem by building sandboxed plugins that hook into backend lifecycles, filter rendered content, and register custom REST API routes under `/api/v1/<slug>/*` without modifying core codebase files.

---

## 2. Plugin Development Lifecycle

```
[ Step 1: Scaffold with `npm run cli -- scaffold:plugin <slug>` (or Admin → Plugins → Download starter) ]
                           |
                           v
[ Step 2: Author plugin.json Manifest (Metadata, entry: "index.cjs", & Permissions) ]
                           |
                           v
[ Step 3: Implement index.cjs (register(ctx) with hooks, filters, and REST routes) ]
                           |
                           v
[ Step 4: Activate & Approve Permissions in Admin → Plugins ]
                           |
                           v
[ Step 5: Package as <slug>.zip and distribute ]
```

---

## 3. Step-by-Step Plugin Creation Tutorial

Third-party plugins run in a **separate Node process** with `--permission` (no filesystem writes, no child processes, no arbitrary network). Every capability must be declared in `plugin.json` and approved by an admin.

### Step 1: Manifest Definition (`plugins/reading-time/plugin.json`)
```json
{
  "slug": "reading-time",
  "name": "Estimated Reading Time",
  "version": "1.0.0",
  "description": "Prepends estimated reading time to post content.",
  "author": "Third Party Developer",
  "entry": "index.cjs",
  "permissions": ["hooks:save_post", "hooks:the_content", "rest:register"]
}
```

### Step 2: Hook, Filter & Route Registration (`plugins/reading-time/index.cjs`)
```javascript
// @ts-check
/**
 * Mayo plugin: reading-time
 * Runs in a sandboxed process; see docs/extension-api.md for ctx, hooks and permissions.
 */
/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    // Action: react to events (permission: hooks:save_post)
    ctx.hooks.on('save_post', async (payload) => {
      console.log('[reading-time] post saved:', payload.postId);
    });

    // Filter: transform rendered post HTML (permission: hooks:the_content)
    ctx.filters.on('the_content', async (html) => {
      const words = html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      const minutes = Math.max(1, Math.ceil(words / 200));
      return `<p><em>Estimated read: ${minutes} min</em></p>${html}`;
    });

    // REST route: GET /api/v1/reading-time/hello (permission: rest:register)
    const router = ctx.createRouter();
    router.get('/hello', (_req, res) => res.json({ plugin: 'reading-time', ok: true }));
    ctx.mountApiRouter('/', router);
  },
};
```

---

## 4. Golden Rules for Plugin Authors
1. **Declare every permission**: Only capabilities listed in `plugin.json` → `permissions` (and approved by the admin) are allowed at runtime.
2. **Handle errors defensively**: Wrap asynchronous operations in `try/catch` blocks; hook/filter/route calls have a 1 s timeout.
3. **Never ship inline scripts in `wp_head` / `wp_footer`**: CSP `script-src 'self'` blocks inline scripts, and filter HTML is passed through Mayo's allowlist sanitiser.
