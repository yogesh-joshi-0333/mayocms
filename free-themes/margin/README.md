# Margin

A free, reading-first blog theme for Mayo (MIT). One calm column with large serif type, the date and
reading time on every post, category and tag archives, search, comments, members-only posts and
newer/older pages. It follows the visitor's light or dark setting, uses only the fonts already on
the device and loads nothing from another site.

Source: `free-themes/margin` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## What it shows

| Where | What |
|---|---|
| Home | Site title and tagline, then the latest posts (Settings → Reading "posts per page") with newer/older links. A published page with the address name `home` adds its text above the list. |
| Post | Categories, title, excerpt as the lede, author, date (Settings → Reading time zone and date format), reading time, cover (featured image or first image), every core block, tags, plugin content after the post, comments. |
| Page | Title, excerpt, cover and blocks (no date or comments). |
| Category, tag, archive | Heading, description and the posts, with newer/older links. |
| Search | A search form that works without JavaScript, and the results. |
| 404 | A short message, a search form and a link home. |

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title), primary colour
  (links and buttons; adjusted for contrast in light and dark mode; Mayo's default blue keeps
  Margin's own ink red), font (Settings → Appearance; the default is a serif reading font).
- **Menus:** the `header` menu (items with children open as a small submenu) and the `footer` menu.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, visible focus outlines, menus that work with the keyboard and without
JavaScript, 4.5:1 contrast for text and links in both colour schemes, and no motion. The only script
(`public/margin/margin.js`) sends forms and comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/margin/margin.js` are copies of the free themes kit in
`free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
