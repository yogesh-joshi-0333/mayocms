# Ember

A free restaurant and café theme for Mayo (MIT), for restaurants, cafés, bars, bakeries and food trucks.
A warm introduction with "Book a table" and "See the menu", a menu page with dishes and prices written
as a normal page, opening hours and address, coming events, guest quotes, news, search, comments and
members-only posts. It follows the visitor's light or dark setting, uses only the fonts already on the
device (a serif for headings) and loads nothing from another site.

Source: `free-themes/ember` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in four steps

1. **Settings → General:** the site title (the restaurant's name) and the tagline. The tagline is the big
   headline of the front page ("Wood-fired food from the market, every evening"), so write it as one
   short sentence.
2. **A page with the address name `menu`:** write the menu as a normal page. Ember reads it as a menu
   as soon as one line ends in a price:

   ```
   ## Starters                      (a heading starts a section)
   Served until 3 pm.               (text before the first dish is the section note)
   Lentil soup — 6.50               (a line ending in a price is a dish)
   Red lentils, cumin, lemon.       (the next line without a price is its description)
   Flatbread ... 4                  (dots, a dash, a | or a tab between the name and the price)
   ```

   Lines can be paragraphs, list items or lines split with Shift+Enter; prices can carry a currency
   mark (`₹350`, `$12`, `9 €`). The menu page then shows the sections with a dotted line between each
   dish and its price, and the front page shows the first six dishes under "From the menu". Pictures and
   tables are left out of a parsed menu; a menu page without any price is shown as written.
3. **A page with the address name `visit`:** opening hours, address and how to get there (a table or a
   columns block works well). Its blocks appear on the front page under "Visit us". Keep it short.
4. **A page with the address name `reservations`:** a form block (Admin → Forms) or a link to the
   booking page of the free **Booking** plugin (`/book`), and one line as its excerpt ("Tables for two to
   ten, we confirm by email"). With this page the header gets a "Book a table" button, the front page
   one too, and every other page a booking band above the footer that shows the excerpt.

News, offers and new dishes are **posts**: a featured image (the card picture), a title, an excerpt and
optionally a category.

Optional: a page `home` (a short "about us" paragraph under the introduction), the free **Events
Calendar** plugin (`free-plugins/mayo-events`: the next three events appear under "Coming up", for live
music or tasting nights) and the free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`: up to
three testimonials appear under "What guests say").

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, "Book a table" (to `reservations`) and "See the menu" (to `menu`), the `home` page text, "From the menu" (first six dishes), "Visit us" (the `visit` page), "Coming up" (events), "What guests say" (quotes), then the newest news as cards with newer/older links. |
| Home, page 2 and on | The news cards with newer/older links. |
| Menu page (`menu`) | Title, excerpt and the menu: sections, notes, dishes with prices and descriptions. |
| Post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content after the post, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the news cards. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except `reservations` | The booking band above the footer (only when a `reservations` page exists). |

Each section that has nothing to show (no menu, no `visit` page, no plugin, no news) is left out, so the
theme looks finished on a new site. A post without a picture gets a lettered card (its initials). How
many cards a page shows is Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body (and the parsed menu).

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, prices and the section lines; adjusted for 4.5:1 contrast in light and dark
  mode; Mayo's default blue keeps Ember's own terracotta), font (Settings → Appearance; the default is
  the device's system font for text and its serif for headings).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the
  header shows "Menu" (when a `menu` page exists) and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus that work with the
keyboard and without JavaScript, 4.5:1 contrast for text, links, prices and buttons in both colour
schemes, dishes as a list with each name as a heading (the dotted line is hidden from screen readers),
quotes as `figure` with `blockquote` and `figcaption`, and the small zoom on card pictures only when the
visitor allows motion. The only script (`public/ember/ember.js`) sends forms and comments to Mayo's
API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/ember/ember.js` are copies of the free themes
kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its
README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
