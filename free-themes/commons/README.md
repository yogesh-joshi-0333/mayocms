# Commons

A free membership site theme for Mayo (MIT): for a club, a community, a paid newsletter, a supporters'
circle or any site with members-only posts. "Join" and "Sign in" in the header, what members get and
your membership plans written on normal pages, members-only posts marked and locked with the plans
beside the sign-in box, quotes from members, common questions, search and comments. It follows the
visitor's light or dark setting, uses only the fonts already on the device and loads nothing from
another site.

Source: `free-themes/commons` in the Mayo repo. Commons does not take payments itself: the "Join" page
can hold a form, a payment link (a button block) or the sign-up of a members plugin.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your site in five steps

1. **Settings → General:** the site title and the tagline. The tagline is the big headline of the front
   page ("A small club for people who love old maps"), so keep it short.
2. **Where "Join" goes:** a page with the address name `join` (or `signup`): a form block from Admin →
   Forms, a payment link as a button block, or how to join, with one line as its excerpt ("Join 400
   members for $5 a month"). Without it, "Join" goes to Mayo's own sign-up form (`/register`) when
   Settings → "Anyone can register" is on, else to the `contact` page.
3. **A page with the address name `perks`:** one heading per perk with a short paragraph under it ("##
   Monthly calls" and "Meet the team and other members live."). The front page shows them as cards under
   the page title (up to nine), with its excerpt as the line under it. A page without headings works too:
   write a list, one perk per item, with a dash or colon before its line ("Monthly calls — Live with the
   team").
4. **A page with the address name `membership`** (or `plans`, or `pricing`): one heading per plan, then
   its price on its own line, one line of description and a list of what it includes:

   ```
   ## Reader
   Free
   The free posts and the newsletter.
   - Weekly newsletter

   ## Member (popular)
   $5 / month
   Everything, and you keep the club going.
   - Every members-only post
   - Monthly calls
   ```

   A price is a line like `$5`, `5 €`, `₹499`, `50 USD`, `From £4` or `Free`, optionally followed by a
   period after `/`, `per` or `a` (`/ month`, `a year`). Add `(popular)`, `(most popular)`,
   `(recommended)`, `(best value)` or `★` to the end of a heading to point that plan out with a "Most
   popular" label. A heading without a price under it is not a plan. Up to four plans are shown, each with
   a "Join" button that goes to the join page with `?plan=<plan>` (for example `/join?plan=member`), so a
   form there can tell which plan was picked. A membership page with no price at all is shown as you
   wrote it.
5. **Members-only posts:** in the post editor set **Visibility → Members**. Visitors who are not signed
   in see the title, excerpt and picture, then a sign-in box and the plans to join.

Optional: a page `home` adds its excerpt under the headline and its text under the introduction. The
free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under "What
members say" and up to four questions under "Common questions", on the front page and under the plans.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "Join" and "See the plans" (or "Sign in"), the `home` page text, "What members get", "New for members" (the newest three members-only posts, marked "Members"), the plans, "What members say", "Common questions", then "Free to read" (the newest public posts) with newer/older links. |
| Home, page 2 and on | Every post card of the page (members-only ones marked) with newer/older links. |
| Membership page | Title, excerpt, the plans as cards with "Join" buttons, plugin content after the page, "Common questions". |
| Members-only post, not signed in | Title, excerpt and facts, then "This post is for members" (sign in, or create an account when registration is open) and "Become a member" with the plans. |
| Post | Title, excerpt, facts (category, date in the site time zone and date format, tags, "Members"), the cover, every core block, plugin content after the post, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards (members-only ones marked). |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |
| Every page except the join, sign-in and account pages | The "Become a member" band above the footer with the join page excerpt and "Join". |

Each section that has nothing to show (no perks page, no prices, no members-only posts, no plugin) is
left out, so the theme looks finished on a new site. Pages are the same for every visitor (Mayo caches
them), so "Sign in" and "Join" always show; a signed-in member reads members-only posts in full.

A visual-editor layout (Admin → Theme Builder, or a post's own design) replaces the post body, and on
the membership page it replaces the plan cards.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, the perk marks and the popular plan; adjusted for 4.5:1 contrast in light and
  dark mode; Mayo's default blue keeps Commons's own indigo), font (Settings → Appearance; the default is
  the device's system font).
- **Settings → "Anyone can register":** shows "Create account" in the members lock, and sends "Join" to
  `/register` when there is no join page.
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the header
  shows "Perks" and "Membership" (when those pages exist), "Blog" (when there are posts), "Search",
  "Sign in" and "Join". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus and questions that work
with the keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour
schemes, perks, plans and plan contents as lists, each plan's button announced as "Join as <plan>",
quotes as `figure` with `blockquote` and `figcaption`, and the small zoom on card pictures only when the
visitor allows motion. The only script (`public/commons/commons.js`) sends forms and comments to Mayo's
API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/commons/commons.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
