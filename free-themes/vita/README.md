# Vita

A free personal resume and CV theme for Mayo (MIT). Your name and role up front with a portrait and
contact links, an experience and education timeline, skill groups, your latest posts as selected work,
and a clean one-column printed CV ("Print or save as PDF"). Everything is written as normal pages, so
there is nothing new to learn. It follows the visitor's light or dark setting, uses only the fonts
already on the device and loads nothing from another site.

Source: `free-themes/vita` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Write your resume as pages

Each part comes from a published page with this address name. A part whose page is missing is left out.

| Page | How it is read |
|---|---|
| `home` | Its featured image is your portrait; its text is the introduction under your name. |
| `experience` (or `work`) | Every heading starts an entry. Write it as `Role — Organisation` (also ` – `, ` - `, ` \| `, ` @ ` or ` at `). The first short line under it with a year or "now" is the period (`2021 – now · Berlin`); the next paragraph is the summary; list items are the points. |
| `education` | The same as experience: `Degree — School`, period, summary, points. |
| `skills` | Every heading starts a group (`Design`, `Code`); its list items, or a line of names split at commas, are the skills. |
| `contact` | Every `mailto:`, `tel:` and web link is shown under your name (other links are left out). |

The home page shows the latest 4 jobs and 3 schools with a link to the whole page; the pages
themselves show every entry. A page that cannot be read this way (no headings, a visual-editor
layout, or members-only) is shown like a normal page.

## What it shows

| Where | What |
|---|---|
| Home | Name (site title), role (tagline), portrait, contact links, print button, introduction, experience, education, skills, then the latest posts as "Selected work and writing" with newer/older links. |
| Experience, education, skills pages | The full timeline or skill groups, with the excerpt as the lede and the print button. |
| Post | Categories, title, excerpt, author, date, reading time, cover, every core block, tags, plugin content, comments. |
| Category, tag, archive, search, 404 | As in the other free themes: heading, posts, newer/older links, a search form that works without JavaScript. |

## Printing

The print styles drop the header, menus, footer, forms, comments and the post list, turn the page
black on white, keep entries together on a page and spell out the address of every web link in the
contact line. The "Print or save as PDF" button appears when JavaScript runs (`public/vita/print.js`);
the browser's own print command uses the same styles.

## Settings it uses

- **Settings → General:** site title (your name), tagline (your role), logo (shown instead of the
  title in the header), primary colour (links and buttons; adjusted for contrast in light and dark
  mode; Mayo's default blue keeps Vita's own teal), font (Settings → Appearance).
- **Menus:** the `header` menu (items with children open as a small submenu) and the `footer` menu.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, visible focus outlines, menus that work with the keyboard and without
JavaScript, 4.5:1 contrast for text and links in both colour schemes, and no motion. The scripts
(`public/vita/vita.js` for forms and comments, `public/vita/print.js` for the print button) are
optional; everything else works without them.

## Shared files

`components/shared/`, `pages/[...slug].astro`, `public/vita/vita.js` and `public/vita/plugins.css` are
copies of the free themes kit in `free-themes/_shared`: change them there and run
`node scripts/free-themes-sync.mjs`.

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
