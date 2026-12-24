# MAC (free Mayo theme)

Agency landing page with hero, about + video link, case-study slider, testimonials, FAQ, blog cards and a call to action. A port of the MIT-licensed **MAC** Astro template to Mayo's theme API. Install it from **Admin → Marketplace → Themes** (or upload a ZIP of this folder), then **Activate**: Mayo builds it on activation. Source: `free-themes/mac` in the Mayo repo.

## Content mapping

| Section | Source in Mayo | Fallback |
|---|---|---|
| Logo, site name, tagline | Settings / customiser (`getSite()`): logo image, title, tagline | MAC mark + title |
| Accent colour | Settings primary colour (lighter/darker shades mixed from it, text colours picked for contrast) | template lime `#99ea48` (also when the colour is Mayo's default `#2563eb`) |
| Header / footer menus | `getMenu('header')` (items with children become mega menus), `getMenu('footer')` (parents with children become columns; header menu if no footer menu) | - |
| Hero title / lead | page `home`: title / excerpt (else tagline) | template text |
| Hero and About numbers, card text, video, CTA title | page `home` custom fields `stat`, `stat_label`, `card_title`, `card_kicker`, `projects`, `projects_label`, `video_url`, `cases_title`, `about_title`, `cta_title` | template text |
| About text | page `home` blocks | template text |
| Brand logos | only while there is no page `home` | - |
| Case studies | model `case_study` (`title`/`name`, `client`, `year`, `category`, `image`, `url`), else posts in category `case-studies`, then `work`, else latest posts | template demo cases |
| Testimonials | model `testimonial` (`quote`, `author`/`name`, `role`, `avatar`) | template demo quotes |
| FAQ | model `faq` (`question`, `answer`) | template demo FAQ |
| Blog cards | 3 latest posts | template demo cards |
| "Get started" / CTA buttons | page `contact` if it exists | hidden (hero button scrolls to the CTA) |
| Newsletter | form with slug `newsletter` (form builder) | not shown |

Templates: `index` (landing), `single`, `page`, `404`. Search, archives and category/tag URLs fall back to the landing template (no dedicated templates yet). Posts and pages render every core block, the members-only lock (viewer cookie), the `post:after-content` slot and comments. `MayoHead`/`MayoFooter`, `body:start` and hreflang come through `layouts/Base.astro` and `pages/[...slug].astro`. The cookie banner a consent plugin adds (for example `free-plugins/mayo-cookie-consent`) is styled in `public/mac/theme.css`.

JavaScript: `public/mac/mac.js` only (no inline scripts, CSP `script-src 'self'`), progressive enhancement: mega menus (also open on hover/focus without JS), mobile menu (`#menu` target without JS), testimonial slider (all quotes listed without JS), FAQ on `<details>`, form/comment submission. The video button links out to YouTube: Mayo's CSP has no third-party `frame-src`, so nothing is embedded.

## Licence and credits

Mayo code in this folder: MIT (Mayo's licence). The original template's code, compiled CSS (`public/mac/template.css`), images and icons: MIT, see [LICENSE-MAC](LICENSE-MAC) (Copyright (c) 2026 Hummingbird UI).

- Template: MAC by [Hummingbird UI](https://hummingbirdui.com), MIT. Design by Shahab Aslam Paracha.
- Compiled CSS includes [Tailwind CSS](https://tailwindcss.com) (MIT) and Hummingbird UI (MIT).
- Icons: [Lucide](https://lucide.dev) (ISC); [Font Awesome Free](https://fontawesome.com) icons, CC BY 4.0 (attribution: Font Awesome by Fonticons, Inc.).
- Font: [Plus Jakarta Sans](https://fonts.google.com/specimen/Plus+Jakarta+Sans) (SIL Open Font License). The template loaded it from Google Fonts; it was not bundled, so MAC names it first in the font stack (used when installed) and otherwise uses the system font. No external font requests.
- Photos: [Unsplash](https://unsplash.com), Unsplash License. IDs: `1600880292203-757bb62b4baf`, `1522071820081-009f0129c71c`, `1559028012-481c04fa702d`, `1551288049-bebda4e38f71`, `1586717791821-3f44a563fa4c`, `1561070791-2526d30994b5`, `1581291518857-4e27b48ff24e`, `1460925895917-afdab827c52f`, `1438761681033-6461ffad8d80`, `1494790108377-be9c29b29330`, `1500648767791-00dcc994a43e`, `1507003211169-0a1dd7228f2d`, `1534528741775-53994a69daeb`, `1472099645785-5658abf4ff4e`.
- Brand logos in the demo hero (Afterpay, Basecamp, Maze) are the template's demo images and are only shown until the site has a `home` page.

Changes from the template: subtle text darkened from `#878c91` to `#5c6166` for WCAG AA contrast; skip link and focus styles; FAQ uses `<details>`; Hummingbird's JavaScript is replaced by `mac.js`.
