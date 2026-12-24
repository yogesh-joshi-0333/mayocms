# Folio

A free portfolio theme for Mayo (MIT), for designers, photographers, studios and anyone who shows
their work. A large introduction, the work as a grid of picture tiles with type filters, project pages
with a full-width cover, facts (type, date, tags) and "More work", search, comments and members-only
posts. It follows the visitor's light or dark setting, uses only the fonts already on the device and
loads nothing from another site.

Source: `free-themes/folio` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## How to use it

Each piece of work is a **post**: give it a featured image (the tile picture and the project cover), a
title, an excerpt (the short line under the title) and one or more **categories** as its type
("Branding", "Photography", "Web"). Write the project story with any blocks: images, galleries,
columns and quotes all have styles.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | The site title as a large heading, the tagline, the text of a published page with the address name `home` (an "about" paragraph), the type filters ("All" and the eight categories with the most posts), then the work grid and newer/older links. |
| Home, page 2 and on | The work grid with newer/older links. |
| Project (post) | Title, excerpt, facts (type, date in the site time zone and date format, tags), the cover (featured image or the first image) at full width, every core block, plugin content after the post, comments, then up to three more projects of the same type. |
| Page | Title, excerpt, cover and blocks (no facts, comments or more work). Good for "About" and "Contact" (add a form block). |
| Category | The type filters with this type marked, its description and its work grid. |
| Tag, archive | Heading and the work grid. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |

A post without a picture gets a lettered tile (its initials), so the grid never has holes. How many
tiles a page shows is Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body.

## Settings it uses

- **Settings → General:** site title (header and home heading), tagline (the line under it), logo
  (shown instead of the title in the header), primary colour (links, buttons and the chosen filter;
  adjusted for contrast in light and dark mode; Mayo's default blue keeps Folio's own teal), font
  (Settings → Appearance; the default is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the
  header shows "Work" and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation for the menu and the type filters (the current one
marked for screen readers), visible focus outlines, menus that work with the keyboard and without
JavaScript, 4.5:1 contrast for text and links in both colour schemes, and the small zoom on tile
pictures only when the visitor allows motion. Tile pictures are decorative copies of the title link, so
screen readers and the keyboard skip them. The only script (`public/folio/folio.js`) sends forms and
comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/folio/folio.js` are copies of the free themes kit in
`free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
