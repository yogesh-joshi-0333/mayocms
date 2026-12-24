# Quire

A free theme for documentation sites on Mayo (MIT): product docs, help centres, knowledge bases, course
notes, internal handbooks. A sidebar with every page in your own order, "On this page" contents built
from the headings, breadcrumbs, previous and next links, a search box on every page, an updates list for
release notes, comments on updates and members-only pages. It follows the visitor's light or dark
setting, uses only the fonts already on the device and loads nothing from another site.

Source: `free-themes/quire` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your docs in three steps

1. **Settings → General:** the site title (the product name) and the tagline. The tagline is the big
   headline above the search box on the front page ("Everything you need to run Acme"), so write it as
   one short sentence.
2. **Write each docs page as a page.** Use headings (level 2, and level 3 under them): Quire gives each
   heading an anchor and lists them under "On this page" when a page has two or more. The excerpt is the
   lead line under the title.
3. **Admin → Menus, the `header` menu, is the sidebar.** An item with children is a section: its label is
   the section title (use `#` as its link, or a page to make that page the section's first entry), its
   children are the pages. Items without children are pages in an untitled section. The order of the menu
   is the reading order, so it also sets the breadcrumbs and the previous / next links. Links to another
   site may sit in the menu; they are left out of previous / next. **Without a header menu** (or with a menu
   that has no submenu and links to none of your pages, such as Mayo's stand-in "Home, Posts") the
   sidebar lists every published page by title (up to 100), which is fine for a small site. A new site
   comes with a sample header menu (Home, Blog, About, Contact): change it to your docs pages.

Optional: a page `home` adds an introduction under the search box. **Posts are updates** (release notes,
announcements): the front page lists the newest ones under "Latest updates", and the header links there
("Updates") once the site has a post.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, a search box, the `home` page text, "Browse the docs" (one card per sidebar section with its first five pages), then "Latest updates" with newer/older links. |
| Home, page 2 and on | The older updates with newer/older links. |
| Page | Breadcrumbs (Home › section › page), title, excerpt, "On this page", every core block with heading anchors, plugin content after the page, "Last updated" (site time zone and date format), previous / next, and the sidebar with the current page marked. |
| Post (update) | The same, with "Updates" in the breadcrumbs, the publish date and comments instead of "Last updated". |
| Category, tag, archive | Heading, description and the list. |
| Search | A search form that works without JavaScript, and the results with pages first. |
| 404 | A short message, a search form and a link home. |

Each part that has nothing to show (no sections, no posts, fewer than two headings) is left out, so the
theme looks finished on a new site. On narrow screens the sidebar follows the article under "All pages".

Members-only pages show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a page's own design) replaces the page body.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (links, buttons, the current page in the sidebar; adjusted for 4.5:1 contrast in light and dark
  mode; Mayo's default blue keeps Quire's own violet), font (Settings → Appearance; the default is the
  device's system font).
- **Menus:** the `header` menu is the sidebar (see above); the `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation (main header, "Documentation" sidebar, "Breadcrumb",
"On this page", "Previous and next page"), the current page marked with `aria-current`, visible focus
outlines, 4.5:1 contrast for text, links and buttons in both colour schemes, anchors that stop below the
sticky header, and smooth scrolling only when the visitor allows motion. The only script
(`public/quire/quire.js`) sends forms and comments to Mayo's API; everything else, search included, works
without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/quire/quire.js` are copies of the free themes
kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its
README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
