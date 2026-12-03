# Journal

A magazine and blog theme for Mayo. Broadsheet-inspired: warm newsprint, serif headlines, column rules, small-caps section kickers and a drop cap. Light and dark mode.

**Licence:** commercial licence, see [LICENSE-COMMERCIAL](../LICENSE-COMMERCIAL). Version and price are in `theme.json` (price is a placeholder until the marketplace listing).

![Home](screenshots/home.png)

## Features

- Front page: nameplate with dateline and motto, a lead story (the newest post with a picture), a "Latest" rail, then up to three category sections (the biggest categories) and a call to action.
- Story cards with category kicker, members badge, author, date and reading time.
- Article layout: kicker, headline, italic dek, byline with reading time, cover image with caption, drop cap, pull quotes, tags, author box, newsletter or membership call to action, comments and "Read next" (same category first).
- Call to action: shows the form with slug `newsletter` when the site has one (Admin → Forms), otherwise "Become a member" when member registration is open, otherwise nothing.
- All core blocks, including Table, Columns, Button, Gallery, Hero, Callout and Form blocks.
- Members-only posts: excerpt plus a sign-in / create-account box until the reader signs in; listings mark them with a "Members" badge.
- Category and tag pages with pagination, search, a 404 page with search and the latest stories.
- Plugin slots, SEO, hreflang links, skip link, landmarks, visible focus, contrast-checked brand colour, reduced motion.

## Customising

| Where | What it changes |
|---|---|
| Admin → Customise | Site title (nameplate), tagline (motto), brand colour (kickers, drop cap, links, buttons), logo (replaces the nameplate text), font (body text) |
| Admin → Menus | Header menu (section bar, one submenu level) and footer menu |
| Admin → Settings | Footer text, comments, member registration (enables the membership call to action) |
| Admin → Forms | A form with slug `newsletter` becomes the newsletter call to action |
| Categories | The three categories with the most posts get a section on the front page |

Styles live in `public/journal/theme.css` (palette and font tokens at the top for light and dark mode).

## Build

From the repository root: `npm run themes:pack -- journal` writes `premium-themes/dist/journal-<version>.zip`.
