# Area F: Developer Experience (DX)

## 1. Timed Hands-On Walkthrough (Using Public Docs Only)

All steps were executed locally on Windows (Node `v26.13.1`) using the built CLI (`packages/core/dist/server/cli.js`) and public docs (`README.md`, `docs/developer-guide.md`, `docs/extension-api.md`).

| Task | Observed Time | Friction / Where I Got Stuck or Read Core Code |
|---|---|---|
| **Install & Build** (`npm install` + `npm run build`) | **8m 00s** (`npm install`) + **~1m 45s** (`npm run build`) | Requires Node `>=26.13.0 <27` (very bleeding-edge; not yet LTS on many hosts) and native build toolchains (`better-sqlite3`, `sharp`, `argon2`). `mayocms` is not on npm yet, so `create-mayo` cannot be used without `npm pack` / git clone. |
| **Build a Theme** (`make:theme dx-theme`) | **18.06s** (just to scaffold 5 files!) | `make:theme` creates an HTML template theme (`index.html`, `post.html`, `archive.html`). Astro themes require `--astro` and `theme:build` (`astro-theme-builder.ts`), and `themes/default` cannot be copied as a reference because it imports internal `src/server/` modules. |
| **Build a Plugin** (`make:plugin dx-plugin`) | **16.32s** to scaffold | Starter `index.cjs` + `plugin.json` is clear and includes `// @ts-check` with `import('mayocms/plugin').MayoPlugin`. However, plugins with a settings page + own table must declare `admin:page` + `models:own` + `models` in `plugin.json`, and `plugin-runner.cjs` lacks `setTimeout`, `Buffer`, `res.setHeader`, and `res.redirect` (`plugin-runner.cjs:274-283, 371-396`). |
| **Small App (Model + Routes + Permissions)** (`make:controller`, `make:view`) | **15.37s** (`make:controller`) + **15.22s** (`make:view`) | `developer-guide.md` is clear on `routes.ts`, `controllers/`, `middleware/`, `views/`. **Major wall:** `ctx.models` is **read-only** (`site-app.ts:158-160`), so any real app that writes to a custom model from a controller must either bypass MVC and hit `/api/v1/models/:model` over HTTP or import internal `model-service.ts`. Views (`renderView`) have no loops or conditionals. |
| **Debug a Deliberate Error** | Fast error on invalid route/controller (`loadSiteRoutes`) | Startup throws clear file + route number errors (`site-app.ts:204, 230`). However, in `watchSiteFiles` (`app.ts:428-442`), only changed site files are re-imported—helper modules imported by a controller stay cached in Node's ESM cache until server restart (`developer-guide.md:5`). |
| **Deploy** | **Blocked / DIY** | No `Dockerfile`, `docker-compose.yml`, systemd unit, or reverse-proxy (Nginx/Caddy) guide exists in `README.md` or `docs/developer-guide.md`. `TRUST_PROXY` is only mentioned in passing. |

---

## 2. Specific DX Findings

1. **15–18 Second CLI Latency (`CONFIRMED`):**
   - `packages/core/src/server/cli.ts:1-56` statically imports `server.ts`, `astro-theme-builder.ts` (which imports `astro`), `sharp`, `adm-zip`, and `ai/assistant.ts` at top level. Even `node dist/server/cli.js make:view dx/index` takes **15.2 seconds**; `npm run cli -- --help` via `tsx` timed out at **>60 seconds** under test load (`root-scripts.test.ts`).
2. **No Plugin Testing Harness (`CONFIRMED`):**
   - `mayocms/plugin` exports TypeScript types (`plugin-api.ts`), and `plugin-runner.cjs` runs plugins in a locked-down `--permission` + `vm` child process, but there is **no exported test helper** (e.g. `createTestPluginRuntime`) for third-party plugin authors to unit-test hooks, routes, or `ctx.models` without spinning up the entire Mayo server.
3. **Types & Editor Ergonomics (`CONFIRMED`):**
   - `mayocms/plugin` and `mayocms/theme` types are well-documented, and `mayo generate:types` generates `mayo-content.d.ts` and `mayo-models.d.ts` (`cli.ts:550-580`).
   - However, `packages/core/package.json:107` depends on `@types/node: ^22.10.0` despite requiring Node `>=26.13.0`.
   - `vite build --config vite.config.admin.ts` emits a CSS warning (`[lightningcss minify] 'disabledinput' is not recognized as a valid pseudo-class`).
4. **Hot Reload Gaps (`CONFIRMED`):**
   - `watchSiteFiles` (`site-app.ts:286`) reloads `routes.ts`, `controllers/`, `middleware/`, `views/`, and `models/`, but ESM module caching means shared `lib/` helpers imported by controllers never reload without restarting Node (`developer-guide.md:5`).
