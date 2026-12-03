# Launch

A product and SaaS landing page theme for Mayo. Precise and calm: grid-paper background, monospace labels, bold tight headlines and a soft glow in the site's brand colour. Light and dark mode.

**Licence:** commercial licence, see [LICENSE-COMMERCIAL](../LICENSE-COMMERCIAL). Version and price are in `theme.json` (price is a placeholder until the marketplace listing).

![Home](screenshots/home.png)

## Why a landing theme (and not a docs theme)

Landing pages with pricing are what most small businesses, startups and agencies buy a theme for, so it reaches more buyers than a documentation theme. Mayo's content model also fits it today: pricing, features and FAQ come from Model Builder models, while a good docs theme needs nested page trees and a sidebar built from them, which Mayo pages do not have yet (pages are flat; menus have one submenu level).

## Features

- Home page: hero with a decorative product window (pure CSS), Features, an Overview from the page `home`, Pricing tables, FAQ (native `<details>`, no JavaScript), the latest posts as a changelog and a closing call to action. Sections without content are left out.
- Pricing cards with a "Most popular" plan, feature check lists and per-plan buttons.
- Docs-style posts and pages: breadcrumb eyebrow, lede, meta line, cover image, comments, "More updates".
- All core blocks, including Table (good for plan comparisons), Columns, Button, Gallery, Hero, Callout and Form blocks.
- Members-only posts and pages: excerpt plus sign-in / create-account box; "Get started" in the top bar links to sign-up when registration is open.
- Search, archives with pagination, 404 page with search.
- Plugin slots, SEO, hreflang links, skip link, landmarks, visible focus, contrast-checked brand colour, works at 320 px, reduced motion.

## Customising

| Where | What it changes |
|---|---|
| Admin → Customise | Site title (brand), tagline (hero headline), brand colour (buttons, glow, chart, ticks), logo, font |
| Admin → Menus | Header menu (one submenu level) and footer menu |
| Admin → Settings | Footer text, comments, member registration ("Get started" button) |
| Page `home` | Overview section; its excerpt is the hero subtitle |

### Model Builder models (public read)

| Model | Fields used |
|---|---|
| `plan` | `name`, `price` (a number gets `currency`, default `$`, in front), `period`, `description`, `features` (one per line, or a JSON array), `featured` (boolean), `cta_label`, `cta_url`, `position` (sort order) |
| `feature` | `title` or `name`, `description` or `summary` |
| `faq` | `question`, `answer` |

The hero button goes to the pricing section when there are plans, otherwise to sign-up (registration open) or `/contact`.

Styles live in `public/launch/theme.css` (palette tokens at the top for light and dark mode).

## Build

From the repository root: `npm run themes:pack -- launch` writes `premium-themes/dist/launch-<version>.zip`.
