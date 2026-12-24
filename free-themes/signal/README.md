# Signal

A free agency and studio theme for Mayo (MIT), for design studios, marketing and web agencies,
consultants and small firms that sell a service. A bold introduction with "Start a project", your
services, case studies as cards with type filters, client quotes, a "Have a project in mind?" band on
every page, search, comments and members-only posts. It follows the visitor's light or dark setting,
uses only the fonts already on the device and loads nothing from another site.

Source: `free-themes/signal` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in four steps

1. **Settings → General:** the site title (your agency's name) and the tagline. The tagline is the big
   headline of the front page ("We design brands people remember"), so write it as one short sentence.
2. **A page with the address name `contact`:** add a form block (Admin → Forms) and write one line as
   its excerpt ("Tell us about your project, we answer within two days"). With this page the header
   gets a "Contact" button, the front page a "Start a project" button and every other page a contact
   band above the footer that shows the excerpt.
3. **A page with the address name `services`:** what you offer. Its blocks appear on the front page
   under "What we do", with a link to the full page; a **columns** block (two or three short texts,
   "Brand identity: logos, colours and voice") becomes a row of service cards. Keep the page short:
   the whole page is shown.
4. **Case studies are posts:** a featured image (the card picture and the cover), a title, an excerpt
   (the line on the card) and a **category** as the type of work ("Branding", "Web", "Campaigns").

Optional: a page `home` (an "about us" paragraph under the introduction) and the free
**FAQ and Testimonials** plugin (`free-plugins/mayo-faq`): its testimonials appear on the front page
under "What clients say" (the three first by their order).

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, "Start a project" (to `contact`) and "See our work", the `home` page text, "What we do" (the `services` page), the type filters ("All" and the eight categories with the most posts), the newest case studies as cards, newer/older links, then up to three client quotes. |
| Home, page 2 and on | The case study cards with newer/older links. |
| Case study (post) | Title, excerpt, facts (type, date in the site time zone and date format, tags), the cover at full width, every core block, plugin content after the post, comments, then up to three more case studies of the same type. |
| Page | Title, excerpt, cover and blocks (no facts, comments or more case studies). |
| Category | The type filters with this type marked, its description and its case studies. |
| Tag, archive | Heading and the case study cards. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except `contact` | The contact band above the footer (only when a `contact` page exists). |

Each section that has nothing to show (no `services` page, no plugin, no quotes) is left out, so the
theme looks finished on a new site. A post without a picture gets a lettered card (its initials). How
many cards a page shows is Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, the chosen filter and the card edges; adjusted for 4.5:1 contrast in light and
  dark mode; Mayo's default blue keeps Signal's own violet), font (Settings → Appearance; the default
  is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the
  header shows "Work" and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation for the menu and the type filters (the current one
marked for screen readers), visible focus outlines, menus that work with the keyboard and without
JavaScript, 4.5:1 contrast for text, links and buttons in both colour schemes, quotes as `figure` with
`blockquote` and `figcaption`, and the small zoom on card pictures only when the visitor allows motion.
Card pictures are decorative copies of the title link, so screen readers and the keyboard skip them.
The only script (`public/signal/signal.js`) sends forms and comments to Mayo's API; everything else
works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/signal/signal.js` are copies of the free themes
kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its
README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
