# MAC (free Mayo theme)

Agency landing page with hero, about + video link, case-study slider, testimonials, FAQ, blog cards and a call to action. A port of the MIT-licensed **MAC** Astro template to Mayo's theme API. Install it from **Admin → Marketplace → Themes** (or upload a ZIP of this folder), then **Activate**: Mayo builds it on activation. Source: `free-themes/mac` in the Mayo repo.

## Content mapping

MAC invents nothing: a section without content of yours is not shown. (Up to 1.0.0 it showed the template's demo customers, numbers and brand logos.)

| Section | Source in Mayo | Fallback |
|---|---|---|
| Logo, site name, tagline | Settings / customiser (`getSite()`): logo image, title, tagline | MAC mark + title |
| Accent colour | Settings primary colour (lighter/darker shades mixed from it, text colours picked for contrast) | template lime `#99ea48` (also when the colour is Mayo's default `#2563eb`) |
| Header / footer menus | `getMenu('header')` (items with children become mega menus), `getMenu('footer')` (parents with children become columns; header menu if no footer menu) | - |
| Hero title / lead | page `home`: title / excerpt | site title / tagline |
| Number and card in the hero | page `home` custom fields `stat`, `stat_label`, `card_title`, `card_kicker` | not shown |
| Number and video in About | page `home` custom fields `projects`, `projects_label`, `video_url` | not shown |
| Section titles | page `home` custom fields `about_title`, `cases_title`, `cta_title` | "About <site title>", "Our work", "Ready to work with us?" |
| About text | page `home` blocks | not shown |
| Case studies | model `case_study` (`title`/`name`, `client`, `year`, `category`, `image`, `url`), else posts in category `case-studies`, then `work` | not shown |
| Testimonials | model `testimonial` (`quote`, `author`/`name`, `role`, `avatar`), else the free FAQ and Testimonials plugin | not shown |
| FAQ | model `faq` (`question`, `answer`), else the same plugin | not shown |
| Blog cards | 3 latest posts | not shown |
| "Get started" / closing panel | page `contact` if it exists | hidden |
| Newsletter | form with slug `newsletter` (form builder) | not shown |

Templates: `index` (landing), `single`, `page`, `archive` (also categories, tags and search), `404`. Posts and pages render every core block, shortcodes, the password and members-only lock, the `post:after-content` slot and comments. `MayoHead`/`MayoFooter`, `body:start` and hreflang come through `layouts/Base.astro` and `pages/[...slug].astro`. The cookie banner a consent plugin adds (for example `free-plugins/mayo-cookie-consent`) is styled in `public/mac/theme.css`.

JavaScript: `public/mac/mac.js` only (no inline scripts, CSP `script-src 'self'`), progressive enhancement: mega menus (also open on hover/focus without JS), mobile menu (`#menu` target without JS), testimonial slider (all quotes listed without JS), FAQ on `<details>`, form/comment submission. The video button links out to YouTube: Mayo's CSP has no third-party `frame-src`, so nothing is embedded.

## Licence and credits

Mayo code in this folder: MIT (Mayo's licence). The original template's code, compiled CSS (`public/mac/template.css`), images and icons: MIT, see [LICENSE-MAC](LICENSE-MAC) (Copyright (c) 2026 Hummingbird UI).

- Template: MAC by [Hummingbird UI](https://hummingbirdui.com), MIT. Design by Shahab Aslam Paracha.
- Compiled CSS includes [Tailwind CSS](https://tailwindcss.com) (MIT) and Hummingbird UI (MIT).
- Icons: [Lucide](https://lucide.dev) (ISC); [Font Awesome Free](https://fontawesome.com) icons, CC BY 4.0 (attribution: Font Awesome by Fonticons, Inc.).
- Font: [Plus Jakarta Sans](https://fonts.google.com/specimen/Plus+Jakarta+Sans) (SIL Open Font License). The template loaded it from Google Fonts; it was not bundled, so MAC names it first in the font stack (used when installed) and otherwise uses the system font. No external font requests.
- Photos: [Unsplash](https://unsplash.com), Unsplash License. IDs: `1600880292203-757bb62b4baf`, `1522071820081-009f0129c71c`.

Changes from the template: subtle text darkened from `#878c91` to `#5c6166` for WCAG AA contrast; skip link and focus styles; FAQ uses `<details>`; Hummingbird's JavaScript is replaced by `mac.js`.

## Changes

- 1.1.0: only your own content on the landing page; archive and search pages; password box; shortcodes; dates in the format from Settings; plugin redirects.
