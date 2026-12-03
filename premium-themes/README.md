# Mayo premium themes

First-party themes sold on the Mayo marketplace. **Commercial licence, not MIT: see [LICENSE-COMMERCIAL](LICENSE-COMMERCIAL).** This folder is not part of the `mayocms` npm package.

| Theme | For | Folder |
|---|---|---|
| Studio | agencies, studios, portfolios | [studio/](studio/) |
| Journal | magazines, blogs, newsletters | [journal/](journal/) |
| Launch | product and SaaS landing pages with pricing | [launch/](launch/) |

## Layout

- `<slug>/`: an Astro source theme (`theme.json`, `layouts/`, `templates/`, `components/`, `public/<slug>/theme.css`), its README and `screenshots/`.
- `_shared/`: code every theme uses, copied in when packing: `components/` → `components/shared/` (block renderer, `<html>` skeleton, menus, comments, members lock, search, helpers), `pages/[...slug].astro` (router: template hierarchy, members cookie, hreflang), `public/` → `public/<slug>/` (`kit.css`, `kit.js`).

## Build and sign

```bash
npm run build                                   # Mayo itself, once
npm run themes:pack                             # every theme -> premium-themes/dist/<slug>-<version>.zip + sha256
npm run themes:pack -- studio                   # one theme
npm run themes:pack -- --key publisher.pem      # also print an Ed25519 signature (marketplace:sign)
```

The ZIPs are prebuilt `astro-ssr` themes: upload them in Admin → Themes or list them in the marketplace catalog with the printed `sha256` and `signature`.

## Rules for all themes

- Only `mayocms/theme` and relative imports. No external fonts, CDNs or inline scripts (CSP `script-src 'self'`); the only JavaScript is `kit.js` (dark-mode switch, mobile menu, form and comment submission) and everything works without it except form submission.
- WCAG 2.2 AA: skip link, landmarks, one `h1`, visible focus, contrast checked for the site's brand colour in light and dark mode (`ensureContrast`).
- Every core block renders (including Table, Columns, Button, Form, Gallery, Hero, Callout, raw HTML).
- Tested by `packages/core/tests/e2e/premium-themes.e2e.ts` (pack, install, activate, axe on home/post/page/search/404 in light and dark mode, members lock). `MAYO_THEME_SCREENSHOTS=1` regenerates the screenshots.
