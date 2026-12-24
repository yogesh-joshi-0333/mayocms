# Garland — free wedding theme for Mayo

`free-themes/garland` is a free (MIT) Astro theme for a wedding (or an engagement, an anniversary, any
celebration with guests): the couple's names, the date and the place, the plan of the day, the people
standing with you, how to get there and an RSVP. It needs no plugin: you write normal pages and Garland
reads them. Light and dark mode follow the visitor's setting, it uses system fonts only and loads nothing
from another site.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Write your wedding site

Put the couple's names in **Settings → General → Tagline** (for example `Asha & Rohan`): it is the big
headline of the front page, with the site title above it.

| Page (address name) | What Garland does with it |
|---|---|
| `home` | Its excerpt is the line under the names. Lines like `Date: Saturday 12 June 2027`, `Time: 4 pm`, `Venue: The Old Orchard`, `City: Udaipur`, `Dress code: Garden formal`, alone in their paragraph, show as a row of facts in the front page; the rest of the page follows below. |
| `the-day` (or `schedule`, `timeline`, `programme`) | Every heading starts a day (`Friday · Welcome dinner`). Every line that starts with a time is a moment: `3:30 pm Ceremony — Rose garden`, `17:00–19:00 Drinks · Terrace`. Text after the title is shown as its detail. The front page shows the first six moments of the first two days; the page itself is the whole timeline with an RSVP button. |
| `wedding-party` (or `party`) | Every heading is a person: the first paragraph under it is the role (`Maid of honour, sister of the bride`), the first picture the photo. Or one list: `Meera Shah — Best friend of the bride`. |
| `our-story` (or `story`) | The front page shows its title, excerpt and featured image (or first picture) with a "Read our story" link. |
| `travel`, `stay`, `registry` | "Plan your visit" cards on the front page (title and excerpt). Also read: `getting-there`; `accommodation`, `hotels`; `gifts`. |
| `rsvp` | The header button "RSVP" and the "Will you join us?" band above the footer go to this page (else to `contact`). Put a form from the built-in form builder on it; its excerpt is the line in the band. |

Posts are the "Updates" on the front page (for example "The shuttle times are out"). With the free **FAQ
and Testimonials** plugin (`mayo-faq`) the front page shows common questions.

A page with a visual-editor layout, or members-only for the visitor, is shown as a normal page. To keep
the whole site for your guests only, make the pages members-only and invite guests as members.

## Accessibility and privacy

One `h1` per page, a skip link, visible focus, real lists and headings for the timeline and the wedding
party, colours checked for contrast in light and dark mode (also with your own primary colour), and less
motion when the visitor asks for it. The only script (`public/garland/garland.js`) sends forms and
comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/garland/garland.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs`.

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
