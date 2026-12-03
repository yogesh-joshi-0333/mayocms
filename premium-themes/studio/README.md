# Studio

An agency and portfolio theme for Mayo. Print-inspired: paper and ink, hairline rules, oversized grotesk headlines and numbered sections. Light and dark mode.

**Licence:** commercial licence, see [LICENSE-COMMERCIAL](../LICENSE-COMMERCIAL). Version and price are in `theme.json` (price is a placeholder until the marketplace listing).

![Home](screenshots/home.png)

## Features

- Home page: statement hero, About (from the page `home`), Services, Case studies, Testimonials and Contact (from the page `contact`, usually holding a Form block). Sections without content are left out and the rest are numbered automatically.
- Case studies come from a Model Builder model `project` when the site has one, otherwise from posts in the category `work`, otherwise from the latest posts.
- Case-study post layout: large title, facts row (author, reading time, members badge), full-width cover (featured image or the first image of the post), comments, "next" link.
- All core blocks, including Table, Columns, Button, Gallery, Hero, Callout and Form blocks (submitted without a page reload).
- Members-only posts and pages show the excerpt and a sign-in / create-account box until the visitor signs in.
- Search page, archive/category/tag pages with pagination, a 404 page with search.
- Plugin slots (`head`, `body:start`, `body:end`, `post:after-content`), SEO and hreflang links from `<MayoHead />`.
- Accessibility: skip link, landmarks, visible focus, 44 px touch targets, reduced motion, contrast-checked brand colour.

## Customising

| Where | What it changes |
|---|---|
| Admin → Customise | Site title, tagline (the hero headline), brand colour (dots, buttons, quote rules, links), logo (replaces the wordmark), font (body text; headlines keep the grotesk) |
| Admin → Menus | Header menu (with one submenu level) and footer menu (the "Index" column) |
| Admin → Settings | Footer text (the "Colophon" column), comments, member registration |
| Page `home` | About section (title, blocks, excerpt under the hero) |
| Page `contact` | Contact band (title, excerpt, blocks) |

### Optional Model Builder models (public read)

| Model | Fields used |
|---|---|
| `service` | `title` or `name`, `summary` or `description` |
| `project` | `title` or `name`, `summary` or `description`, `client`, `year`, `image` (URL), `url` |
| `testimonial` | `quote`, `author` or `name`, `role` or `company` |

Styles live in `public/studio/theme.css` (palette tokens at the top for light and dark mode).

## Build

From the repository root: `npm run themes:pack -- studio` writes `premium-themes/dist/studio-<version>.zip`.
