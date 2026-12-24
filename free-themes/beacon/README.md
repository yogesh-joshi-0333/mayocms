# Beacon

A free landing page theme for Mayo (MIT): for a product, an app, a SaaS, a book, a course launch or an
event. A big headline with "Get started", your features as cards and your pricing plans written on
normal pages, quotes from customers, common questions, a blog, search, comments and members-only posts.
It follows the visitor's light or dark setting, uses only the fonts already on the device and loads
nothing from another site.

Source: `free-themes/beacon` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in four steps

1. **Settings → General:** the site title (the product name) and the tagline. The tagline is the big
   headline of the front page ("Invoices that send themselves"), so keep it short.
2. **The page where "Get started" goes:** a page with the address name `signup` (a form block from
   Admin → Forms, or a link to your app), with one line as its excerpt ("Free for 14 days, no card
   needed"). Without it, "Get started" goes to the `contact` page (a new site already has one).
3. **A page with the address name `features`:** one heading per feature with a short paragraph under
   it ("## Sends itself" and "Set the date once and every invoice goes out on time."). The front page shows them
   as numbered cards (the first paragraph after each heading; up to nine), with the page title as the
   section heading and its excerpt as the line under it. A page without headings works too: write a
   list, one feature per item, with a dash or colon before its line ("Fast setup — Ready in a minute").
4. **A page with the address name `pricing`:** one heading per plan, then its price on its own line,
   one line of description and a list of what it includes:

   ```
   ## Starter
   Free
   For one person trying it out.
   - 3 projects
   - Email support

   ## Pro (popular)
   $19 / month
   For small teams.
   - Unlimited projects
   - Priority support
   ```

   A price is a line like `$19`, `19 €`, `₹499`, `19.99 USD`, `From £9` or `Free`, optionally followed
   by a period after `/`, `per` or `a` (`/ month`, `per user per month`, `a year`). Add `(popular)`,
   `(most popular)`, `(recommended)`, `(best value)` or `★` to the end of a heading to point that plan out
   with a "Most popular" label. A heading without a price under it (an introduction, a questions part) is
   not a plan. Up to four plans are shown, on the front page and on the pricing page itself as cards,
   each with a "Get started" button. A pricing page with no price at all is shown as you wrote it.

Optional: a page `home` adds its excerpt under the headline and its text under the introduction. The
free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under "What people
say" (use the role field for the job and company) and up to four questions under "Common questions"
(they open in place, and link to `/faq`), on the front page and under the plans.

Blog posts are **posts**: a featured image (the card picture), a title, an excerpt and optionally a
category.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "Get started" and "See pricing" (or "Learn more" to the features), the `home` page text, the features, "What people say", the plans, "Common questions", then the newest posts as cards under "From the blog" with newer/older links. |
| Home, page 2 and on | The post cards with newer/older links. |
| Pricing page | Title, excerpt, the plans as cards, plugin content after the page, "Common questions". |
| Post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content after the post, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except the start page | The "Ready to start?" band above the footer with the start page excerpt and "Get started". |

Each section that has nothing to show (no features page, no prices, no plugin, no posts) is left out, so
the theme looks finished on a new site. A post without a picture gets a lettered card (its initials). How
many cards a page shows is Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in. A visual-editor layout
(Admin → Theme Builder, or a post's own design) replaces the post body, and on the pricing page it
replaces the plan cards.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, the feature numbers and the popular plan; adjusted for 4.5:1 contrast in light
  and dark mode; Mayo's default blue keeps Beacon's own orange), font (Settings → Appearance; the default
  is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the header
  shows "Features" and "Pricing" (when those pages exist), "Blog" (when there are posts) and "Search".
  The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus and questions that work
with the keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour
schemes, features, plans and plan contents as lists, each plan's button announced as "Get started with
<plan>", quotes as `figure` with `blockquote` and `figcaption`, and the small zoom on card pictures only
when the visitor allows motion. The only script (`public/beacon/beacon.js`) sends forms and comments to
Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/beacon/beacon.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
