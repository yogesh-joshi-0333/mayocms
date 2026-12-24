# Hearth

A free real estate theme for Mayo (MIT): for an estate agent, a broker, a letting agency or someone
selling a few homes. Listings are normal posts with a few fact lines (price, beds, baths, area, location,
status) and a viewing button, so it works today without a property plugin: the button goes to your
booking link, a viewing form or your contact page. Listing cards with prices and status labels, a search
box on the front page, the areas you cover, clients' quotes, common questions, a blog, a "Thinking of
selling?" band on every page, comments and members-only posts. It follows the visitor's light or dark
setting, uses only the fonts already on the device and loads nothing from another site.

Source: `free-themes/hearth` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Set up your listings in four steps

1. **Settings → General:** the site title (your agency) and the tagline. The tagline is the big headline
   of the front page ("Homes in Riverside, sold with care").
2. **Posts → Categories:** a category with the address name `listings` (or `properties`, `homes`). Every
   post in it is a listing; its archive (`/category/listings`) is the property list, and "See properties"
   on the front page goes there.
3. **One post per property**, in that category: a featured image, the title ("3-bed house on Mill Lane"),
   a one-line excerpt, and in the text:
   - **facts**, each on its own line as `Label: value`, in a paragraph of their own (one per line with
     Shift+Enter, or one per paragraph): `Price: $450,000` (also `Rent: $1,800 / month`, `₹85,00,000`,
     `From £350,000`, `Price on request` or `POA`; a reduced price is `Price: $420,000 (was $450,000)`),
     `Status: For sale` (`For rent`, `Under offer`, `Sold`, `Let`), `Type: House`, `Beds: 3`, `Baths: 2`,
     `Area: 1,450 sq ft`, `Plot: 0.2 acres`, `Location: Riverside`, `Year built: 1998`, `Parking: 2 cars`
     and `Available: 1 March`. Other labels are not facts and stay in the text;
   - **a button block** (Admin editor → Button) with your booking link: its label becomes the viewing
     button ("Book a viewing" when it has none). Without a button, the listing shows **"Book a viewing"**
     to a page with the address name `viewing` (or `book-a-viewing`; a form block from Admin → Forms), or
     "Ask about it" to the `contact` page; the listing's address name is added to the link
     (`/viewing?property=3-bed-house-mill-lane`).
   The fact lines and the button are shown in the listing box and not repeated in the text. A listing
   whose status is `Sold`, `Let` or `Rented`, or that has the tag `sold`, shows that label, a grey picture
   on its card and "This property is no longer available" in place of the button. Other tags are shown
   under the text as "Features" (`garden`, `garage`).
4. Optional pages: `valuation` (or `sell`; the "Book a valuation" button and the band above the footer,
   with its excerpt as the line; `contact` otherwise), `areas` (its list items, or a line with commas, as
   "Areas we cover" on the front page) and `home` (its excerpt under the headline and its text on the
   front page).

The free **FAQ and Testimonials** plugin (`free-plugins/mayo-faq`) adds up to three quotes under "What
clients say" and up to four questions under "Common questions". Posts that are not listings are the
**blog** (market news, buying tips).

## What it shows

| Where | What |
|---|---|
| Home, page 1 | Site title and the tagline as the headline, the `home` excerpt, "See properties" and "Book a valuation", a "Find a home" search box, the `home` page text, "Latest properties" (the newest six), "Areas we cover", "What clients say", "Common questions", then the newest blog posts under "From the blog" with newer/older links. |
| Home, page 2 and on | The blog posts with newer/older links. |
| Properties (`/category/listings`) | "Properties", the category name and description, the listing cards (picture with the status, price and old price, title, location, beds · baths · area, excerpt), newer/older properties. |
| Listing | Category, title, location, excerpt and the listing box (price and old price, status, facts, the viewing button) beside the picture; then the rest of the post, features (tags), plugin content after the post, comments and "More properties" (up to three). |
| Blog post | Title, excerpt, facts (category, date in the site time zone and date format, tags), the cover, every core block, plugin content, comments, then up to three more posts of the same category. |
| Page | Title, excerpt, cover and blocks. |
| Every page | "Thinking of selling?" with "Book a valuation" above the footer, except on the valuation page itself and the sign-in and account pages. |
| Category, tag, archive | Heading, description and the cards (listings show their price and facts everywhere). |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |

Each section that has nothing to show (no listing category, no listings, no areas, no plugin, no posts)
is left out, so the theme looks finished on a new site. A listing without a picture gets a lettered card.
The front page reads Settings → Reading "posts per page" posts and leaves the listings out of the blog,
so a blog page can show fewer cards when listings are among the newest posts.

Members-only posts show a sign-in box to visitors who are not signed in (a members-only listing shows it
in place of the listing box and the text). A visual-editor layout (Admin → Theme Builder, or a post's own
design) replaces the post or listing body.

Hearth does not run a property database, map or mortgage calculator: it presents listings and sends the
visitor to the place where they book a viewing. A property plugin with search filters can come later; the
listings stay normal posts.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header), primary
  colour (buttons, links, status labels; adjusted for 4.5:1 contrast in light and dark mode; Mayo's
  default blue keeps Hearth's own deep teal-blue), font (Settings → Appearance; the default is the
  device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu), for example "Properties"
  (`/category/listings`), "Sell" (`/valuation`) and "About" (`/about`); a search link is always there.
  The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation, visible focus outlines, menus that work with the
keyboard and without JavaScript, 4.5:1 contrast for text, links and buttons in both colour schemes, the
listing facts as a description list, prices read as "Price: $420,000 Was $450,000", the status in the
card title for screen readers (the label on the picture is decoration), the viewing button announced
with the listing name ("Book a viewing: 3-bed house on Mill Lane"), quotes as `figure` with
`blockquote` and `figcaption`, questions as disclosures that work without JavaScript, and the small zoom
on card pictures only when the visitor allows motion. The only script (`public/hearth/hearth.js`) sends
forms and comments to Mayo's API; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/hearth/hearth.js` are copies of the free
themes kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see
its README).

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
