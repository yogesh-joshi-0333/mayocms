# Press

A free magazine theme for Mayo (MIT). A centred masthead with a section bar, the newest post as a large
lead story, the latest posts in a grid with their pictures, a front-page section for each of the three
biggest categories, "More in <section>" stories under every post, search, comments and members-only
posts. It follows the visitor's light or dark setting, uses only the fonts already on the device and
loads nothing from another site.

Source: `free-themes/press` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## What it shows

| Where | What |
|---|---|
| Home, page 1 | The newest post as the lead story (picture, section, title, excerpt), the next posts in a grid ("Latest"), newer/older links, then a section for each of the three categories with the most posts (up to four of their newest posts not already shown) and a "Topics" list of every category. A published page with the address name `home` adds its text below the lead. |
| Home, page 2 and on | The grid of posts with newer/older links. |
| Post | Section (first category), title, excerpt as the lede, author, date (Settings → Reading time zone and date format), reading time, cover (featured image or first image), every core block, tags, plugin content after the post, comments, then up to three more stories from the same section. |
| Page | Title, excerpt, cover and blocks (no date, comments or more stories). |
| Category, tag, archive | Heading, the category description, the newest story large, the rest in a grid, newer/older links. |
| Search | A search form that works without JavaScript, and the results as a compact list. |
| 404 | A short message, a search form and a link home. |

How many posts the lead and grid show is Settings → Reading "posts per page". Story pictures are the
featured image, or the first image in the post.

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body.

## Settings it uses

- **Settings → General:** site title (the masthead), tagline, logo (shown instead of the title),
  primary colour (section names, links and buttons; adjusted for contrast in light and dark mode;
  Mayo's default blue keeps Press's own crimson), font (Settings → Appearance; the default is a serif
  body with sans-serif headlines).
- **Menus:** the `header` menu fills the section bar (items with children open as a small submenu).
  Without a header menu, the bar lists the six categories with the most posts. The `footer` menu goes
  in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page (on the front page it names the site for screen readers), section
headings for every block of stories, visible focus outlines, menus that work with the keyboard and
without JavaScript, 4.5:1 contrast for text and links in both colour schemes, and no motion. Story
pictures are decorative copies of the title link, so screen readers and the keyboard skip them. The only
script (`public/press/press.js`) sends forms and comments to Mayo's API; everything else works without
it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/press/press.js` are copies of the free themes kit in
`free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
