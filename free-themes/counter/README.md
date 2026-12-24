# Counter

A free shop starter theme for Mayo (MIT): for a small store, a maker, a studio or a local shop that sells
a few dozen things. Products are normal posts with a price line and a buy button, so it works today
without a shop plugin: the button goes to your payment link (for example a Stripe Payment Link), your
page on a marketplace, or an order form on your own site. Sale and sold-out labels, "New in" on the front
page, short promises ("Free delivery"), customer quotes, a journal, search, comments and members-only
posts. It follows the visitor's light or dark setting, uses only the fonts already on the device and
loads nothing from another site.

Source: `free-themes/counter` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your shop in four steps

1. **Settings → General:** the site title (the shop name) and the tagline. The tagline is the big
   headline of the front page ("Hand-dyed wool, made in small batches").
2. **Posts → Categories:** a category with the address name `shop` (or `products`). Every post in it is a
   product; its archive (`/category/shop`) is the shop, and "Shop now" on the front page goes there.
3. **One post per product**, in that category: a featured image (the product picture, shown square),
   the title, a one-line excerpt, and in the text:
   - **the price** on its own line: `$24`, `24 €`, `₹1,499`, `19.99 USD`, `From £9` or `Free`. A sale is
     the new price and the old one: `$18 (was $24)` or `$18 was $24` (the old price is shown struck
     through with a "Sale" label). The first such line is the price;
   - **a button block** (Admin editor → Button) with your payment or shop link: its label becomes the
     buy button ("Buy now" when it has none). Without a button, the product shows **"Order"** to a page
     with the address name `order` (a form block from Admin → Forms), or "Ask about it" to the `contact`
     page; the product's address name is added to the link (`/order?product=blue-scarf`);
   - anything else (sizes, care, a gallery) is shown under "Details". The price line and the button are
     not repeated there.
   Tag a product `sold-out` to show "Sold out" on its card and its page; its buy button is then disabled.
4. Optional pages: `about` ("Our story" button and menu link), `home` (its excerpt under the headline
   and its text on the front page), and `promises`: a list, one promise per item, with a dash or colon
   before its line ("Free delivery — On orders over $50", "Returns: 30 days"). Up to four are shown as a
   row under the headline.

The free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under "What
customers say". Posts that are not products are the **journal** (news, behind the scenes, guides).

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "Shop now" and "Our story", the promises, the `home` page text, "New in" (the newest eight products), "What customers say", then the newest journal posts under "From the journal" with newer/older links. |
| Home, page 2 and on | The journal posts with newer/older links. |
| Shop (`/category/shop`) | "Shop", the category name and description, the product cards (square picture, title, price, sale or sold-out label, excerpt), newer/older products. |
| Product | The picture and the buying box side by side: category, title, excerpt, price (and old price), sold out, the buy button, tags; then "Details" (the rest of the post), plugin content after the post, comments and "You may also like" (up to four other products). |
| Journal post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Category, tag, archive | Heading, description and the cards (products show their price everywhere). |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |

Each section that has nothing to show (no shop category, no products, no promises, no plugin, no
posts) is left out, so the theme looks finished on a new site. A product without a picture gets a
lettered card. The front page reads Settings → Reading "posts per page" posts and leaves the products out
of the journal, so a journal page can show fewer cards when products are among the newest posts.

Members-only posts show a sign-in box to visitors who are not signed in (a members-only product shows
it in place of the buying box). A visual-editor layout (Admin → Theme Builder, or a post's own design)
replaces the post or product body.

Counter does not take payments, keep stock or have a cart: it shows products and sends the visitor to
the place where they pay. A shop plugin with a cart can come later; the products stay normal posts.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, sale labels; adjusted for 4.5:1 contrast in light and dark mode; Mayo's default
  blue keeps Counter's own rose), font (Settings → Appearance; the default is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the header
  shows "Shop" (when the shop category exists), "Our story" (when the `about` page exists), "Journal"
  (when there are posts) and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus that work with the
keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour schemes,
prices read as "Price: $18 Was $24", the buy button announced with the product name ("Buy now: Blue
scarf"), a sold-out button that is really disabled and says so, promises and quotes as lists, quotes as
`figure` with `blockquote` and `figcaption`, and the small zoom on card pictures only when the visitor
allows motion. The only script (`public/counter/counter.js`) sends forms and comments to Mayo's API;
everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/counter/counter.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
