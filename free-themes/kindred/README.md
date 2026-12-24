# Kindred

A free nonprofit theme for Mayo (MIT): for a charity, a foundation, a community group, a school fund or
any cause. A "Donate" button in the header, your impact figures, programmes and gift amounts written on
normal pages, coming events, stories, common questions, news, and a "Support our work" band on every
page. It follows the visitor's light or dark setting, uses only the fonts already on the device and loads
nothing from another site.

Source: `free-themes/kindred` in the Mayo repo. Kindred does not take payments itself: the gift amounts
and "Give another amount" go to the first button of your donate page (a payment link from your payment
provider, or a form), with `?amount=<number>` added so a payment page that reads it can preset the gift.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in five steps

1. **Settings → General:** the site title and the tagline. The tagline is the big headline of the front
   page ("Clean water for every village"), so keep it short.
2. **A page with the address name `donate`** (or `give`): one line as its excerpt ("Every gift goes to the
   work"), a list of gift amounts, one per item, the amount first and what it does after a dash or colon,
   and a button block with your payment link:

   ```
   - $25 — School books for one child
   - $50 — A water filter for a family
   - $120 — A month of meals for a classroom
   [Button: Donate → https://pay.example.org/kindred]
   ```

   An amount is `$25`, `₹500`, `50 €` or `25 USD` at the start of the item. Up to six amounts are shown
   as cards with "Give $25" buttons to the button's address with `?amount=25` (without a button, to the
   donate page itself). The donate page shows the cards under its title, then the rest of the page (the
   amount lists are left out, as the cards show them). Without a donate page, "Donate" goes to the
   `contact` page.
3. **A page with the address name `impact`:** one figure per line or list item: `12,400 meals served`,
   `38 — villages reached`, `Volunteers: 1,200` or `92% of every gift goes to the work`. A figure is a
   number at the start or the end of the line, with an optional currency, `%`, `+`, `k`, `m` or `million`.
   The front page shows the first four large, under the page title and its excerpt. Lines without a
   number are left out there and stay on the page.
4. **A page with the address name `programs`** (or `programmes`, or `our-work`): one heading per
   programme with a short paragraph under it ("## Clean water" and "Wells and filters in 12 villages.").
   The front page shows up to six as numbered cards. A page without headings works too: a list, one
   programme per item, with a dash or colon before its line.
5. **A page with the address name `get-involved`** (or `volunteer`): how to volunteer, fundraise or
   spread the word. The front page's second button goes there ("Get involved"); without it, to `about`
   ("About us").

Optional: a page `home` adds its excerpt under the headline and its text under the introduction. The
free **Events Calendar** plugin (`free-plugins/mayo-events`) adds the next three events under "Coming
up". The free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under
"Stories" and up to four questions under "Common questions", on the front page and the donate page.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "Donate" and "Get involved" (or "About us"), the `home` page text, "Our impact", "Our work", "Ways to give" (the gift amounts), "Coming up", "Stories", "Common questions", then "News" (the newest posts) with newer/older links. |
| Home, page 2 and on | The post cards of the page with newer/older links. |
| Donate page | Title, excerpt, the gift amounts as cards with "Give <amount>" and "Give another amount", the rest of the page, plugin content after the page, "Common questions". Without amounts: the normal page view. |
| Post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content after the post, comments, then up to three more posts of the same category. |
| Members-only post, not signed in | Title, excerpt and facts, then "This post is for members" (sign in, or create an account when registration is open). |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except the donate, sign-in and account pages | The "Support our work" band above the footer with the donate page excerpt and "Donate". |

Each section that has nothing to show (no impact page, no programmes, no amounts, no plugin) is left out,
so the theme looks finished on a new site. A visual-editor layout (Admin → Theme Builder, or a post's own
design) replaces the post body, and on the donate page it replaces the amount cards.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, figures and the programme marks; adjusted for 4.5:1 contrast in light and dark
  mode; Mayo's default blue keeps Kindred's own teal), font (Settings → Appearance; the default is the
  device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the header
  shows "Our work", "Impact" and "Get involved" (when those pages exist), "News" (when there are posts),
  "Search" and "Donate". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line (a good place for your charity
  number).
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus and questions that work
with the keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour
schemes, impact figures as a description list (label and figure read together), programmes and amounts
as lists, each amount's button announced as "Give <amount>", quotes as `figure` with `blockquote` and
`figcaption`, and the small zoom on card pictures only when the visitor allows motion. The only script
(`public/kindred/kindred.js`) sends forms and comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/kindred/kindred.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
