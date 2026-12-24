# Keystone

A free theme for local service businesses on Mayo (MIT): plumbers, electricians, cleaners, builders,
gardeners, repair shops, movers, tutors. A clear introduction with "Get a quote" and a tap-to-call
button, your services as cards written on a normal page, the areas you cover, customer reviews, common
questions, tips and news, search, comments and members-only posts. It follows the visitor's light or dark
setting, uses only the fonts already on the device and loads nothing from another site.

Source: `free-themes/keystone` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in four steps

1. **Settings → General:** the site title (the business name) and the tagline. The tagline is the big
   headline of the front page ("Plumbing and heating repairs across North London, seven days a week"),
   so write it as one short sentence.
2. **The page with the address name `contact`** (a new site already has one): put your phone number on
   it, as a link (`tel:+442079460958`) or as plain text ("Call us on 020 7946 0958"). Keystone takes the
   first `tel:` link, or else the first phone number in the text, and shows it as a tap-to-call link in
   the header, in the introduction and in the band above the footer. Without a number those buttons are
   left out.
3. **A page with the address name `services`:** one heading per service with a short paragraph under it
   ("## Boiler repair" and "Same-day visits for most breakdowns."). The front page shows them as cards
   under "Our services" (the first paragraph after each heading; up to nine). A page without headings
   works too: write a list, one service per item, with a dash or colon before its line
   ("Boiler repair — Same-day visits").
4. **A page with the address name `areas`:** the towns or districts you cover, as a list ("Camden",
   "Islington", ...) or on one line split with commas. They appear on the front page under "Areas we
   cover" with a link to the page (where you can add a map picture or more detail).

Optional: a page `quote` with a form block (Admin → Forms: name, phone, what needs doing) and one line as
its excerpt ("Free quotes, usually the same day"). "Get a quote" goes there; without it, it goes to the
`contact` page. A page `home` adds a short "about us" paragraph under the introduction. The free **FAQ
and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three reviews under "What customers say"
(use the role field for the town or the job) and up to four questions under "Common questions" (they open
in place, and link to `/faq`).

Tips, news and finished jobs are **posts**: a featured image (the card picture), a title, an excerpt and
optionally a category.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, "Get a quote" and "Call <number>", the `home` page text, "Our services" (cards), "Areas we cover", "What customers say", "Common questions", then the newest posts as cards with newer/older links. |
| Home, page 2 and on | The post cards with newer/older links. |
| Post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content after the post, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except the quote page | The "Need a hand?" band above the footer with "Get a quote" and the phone number (when the site has either). |

Each section that has nothing to show (no services page, no areas, no plugin, no posts) is left out, so
the theme looks finished on a new site. A post without a picture gets a lettered card (its initials). How
many cards a page shows is Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, the phone number and the line on the service cards; adjusted for 4.5:1
  contrast in light and dark mode; Mayo's default blue keeps Keystone's own green), font (Settings →
  Appearance; the default is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the header
  shows "Services" and "Areas" (when those pages exist) and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus and questions that work
with the keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour
schemes, the phone link announced as "Call <number>", services and areas as lists, reviews as `figure`
with `blockquote` and `figcaption`, and the small zoom on card pictures only when the visitor allows
motion. The only script (`public/keystone/keystone.js`) sends forms and comments to Mayo's API;
everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/keystone/keystone.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
