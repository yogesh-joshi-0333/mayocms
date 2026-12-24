# Podium — free event and conference theme for Mayo

`free-themes/podium` is a free (MIT) Astro theme for a conference, a meetup, a festival or any event with
a date, a schedule, speakers and tickets. It needs no plugin: you write normal pages and Podium reads them.
Light and dark mode follow the visitor's setting, it uses system fonts only and loads nothing from
another site.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Write your event

| Page (address name) | What Podium does with it |
|---|---|
| `home` | Its excerpt is the line under the headline (the site tagline). Lines like `Date: 13–14 May 2027`, `Time: 9 am – 6 pm`, `Venue: Riverside Hall`, `City: Pune`, `Format: Hybrid`, alone in their paragraph, show as a row of event facts in the front page; the rest of the page follows below. |
| `schedule` (or `agenda`, `programme`, `program`) | Every heading starts a day or a track. Every line that starts with a time is a session: `09:00 Doors open`, `9:30 am — Opening keynote — Asha Rao · Main hall`, `11:00–11:45 Building for everyone`. Text after the title is shown as its detail. The front page shows the first four sessions of the first two days; the page itself is a full timetable. |
| `speakers` | Every heading is a speaker: the first paragraph under it is the role, the first picture the photo. Or one list: `Asha Rao — Head of Design, Northwind`. |
| `tickets` (or `registration`) | Every heading with a price under it is a ticket: `$149 / person`, `Free`, `From €49`; other text is its description and list items say what it includes. Add `(popular)` to a heading for a "Most popular" label, `(sold out)` to mark it sold out. The page's first button (for example a link to your ticket shop) is where every "Get this ticket" button goes, with `?ticket=<name>`; without a button they go to the tickets page. The header button "Get tickets" and the "Join us" band above the footer go to this page (else to `contact`). |
| `sponsors` (or `partners`) | List items are sponsor names, grouped under the heading above them (`Gold`, `Community partners`). |

Posts are the event news ("News" on the front page). With the free **FAQ and Testimonials** plugin
(`mayo-faq`) the front page and the tickets page show common questions; with the free **Events Calendar**
plugin (`mayo-events`) the front page shows "More events".

A page with a visual-editor layout, or members-only for the visitor, is shown as a normal page.

## Accessibility and privacy

One `h1` per page, a skip link, visible focus, real lists and headings for the timetable, speakers and
tickets, colours checked for contrast in light and dark mode (also with your own primary colour), and
less motion when the visitor asks for it. The only script (`public/podium/podium.js`) sends forms and
comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/podium/podium.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs`.

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
