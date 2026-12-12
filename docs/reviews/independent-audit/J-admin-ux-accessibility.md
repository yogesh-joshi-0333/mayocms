# Area J: Admin UX & Accessibility (WCAG 2.2 AA)

## 1. Automated Axe-Core E2E Results

Playwright + `@axe-core/playwright` (`npm run test:e2e`) was run across the public site, admin SPA, and premium themes:

- **Default public site (`accessibility.e2e.ts`, 7 pages):** Home, post, page, search, 404, member login, member sign-up — **PASSED** (0 serious/critical violations).
- **Admin SPA (`accessibility.e2e.ts`, 14 screens):** Login, dashboard, posts list, media, settings, users, themes, plugins, menus, forms, models, routes, customise, post editor with table block — **PASSED** (0 serious/critical violations).
- **Flows (`flows.e2e.ts`, 4 flows):** Admin login, create/publish post with table via keyboard, upload media, change colour in Customise — **PASSED**.
- **Premium theme `bistro` (`premium-themes.e2e.ts`, 8 checks):** **PASSED** (including dark mode and 320px reflow).
- **Premium theme `journal` (`premium-themes.e2e.ts:253`):** **FAILED (`CONFIRMED`)**:
  - `[serious] target-size: All touch targets must be 24px large, or leave sufficient space`
  - Element: `.story-lead > .story-text > .kicker > a[href$="work"]` (`42.5px by 19.2px`, below the 24x24px WCAG 2.2 AA `2.5.8 Target Size (Minimum)` threshold).
  - Because `journal` failed in the serial run, `launch`, `practice`, and `studio` (31 tests) did not execute.
- **Bundled `mac` theme (`theme-mac.e2e.ts`, 4 checks):** **PASSED**.

---

## 2. Admin UX & Performance Observations

1. **Heavy Admin SPA chunks (`CONFIRMED`):**
   - `npm run build` outputs `dist/admin/assets/grapes-CupFbAPY.js` at **1,102.77 kB** (290.26 kB gzip) and `PostEditorView-BMyqWNrI.js` at **542.67 kB** (167.56 kB gzip), triggering Vite's >500 kB chunk warning.
2. **Large monolithic React view components (`CONFIRMED`):**
   - `PostEditorView.tsx` (757 lines), `PluginPageView.tsx` (688 lines), `UsersView.tsx` (662 lines), `RoutesView.tsx` (604 lines), `TipTapEditor.tsx` (588 lines), `ThemesView.tsx` (537 lines).
3. **Admin Users list scalability (`CONFIRMED`):**
   - `UsersView` calls `GET /api/v1/users`, which returns the entire `users` table without pagination (`routes/users.ts:421-442`). At 10k+ users, the browser must download, parse, and render a multi-megabyte JSON payload.
4. **CSS build warning (`CONFIRMED`):**
   - `vite.config.admin.ts` build logs `[lightningcss minify] 'disabledinput' is not recognized as a valid pseudo-class` in `.disabled\:hover\:bg-transparent:hover:disabledinput`.
