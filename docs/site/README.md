# Website and documentation (mayo.devyogesh.com)

| Folder | Published at | Edit |
|---|---|---|
| `homepage/` | `/` | `scripts/site-pages.mjs` for the HTML; `style.css` and `site.js` here |
| `src/content/docs/` | `/docs/` | the `.mdx` files; menu in `astro.config.mjs` |
| `marketplace/` | `/marketplace/`, `/api/marketplace/` | `catalog.json` |

## Build and check

```bash
npm run build                     # from the repo root (screenshots use the built app)
node scripts/site-screenshots.mjs # only when the screens changed
node scripts/site-pages.mjs       # home, themes, security, robots.txt, sitemap.xml, plugin schema
cd docs/site && npm install && npm run build && cd ../..
node scripts/site-links.mjs       # internal links
node scripts/site-check.mjs       # accessibility, mobile overflow, console errors
```

## Publish

Upload the contents of `homepage/` to the site root and `dist/` to `docs/`. Upload only: do not delete the
server folder first, because the marketplace files live there too.
