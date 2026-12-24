# Loupe

A free photography theme for Mayo (MIT), for photographers, photo studios and anyone whose site is
mostly pictures. The newest photo as a full-width lead, the rest as an uncropped photo wall (every
picture keeps its own shape) with collections, photo pages with shot details (camera, lens, settings,
place) and a full-screen viewer you can step through with the keyboard, a "prints and sessions" band,
search, comments and members-only posts. It follows the visitor's light or dark setting, uses only
the fonts already on the device and loads nothing from another site.

Source: `free-themes/loupe` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## How to use it

Each photo, or photo story, is a **post**: give it a featured image (the picture on the wall and on
the photo page), a title, an excerpt (the short line under the title) and a **category** as its
collection ("Portraits", "Street", "Weddings"). Add more pictures with image and gallery blocks: a post
with several photos shows "5 photos" on the wall.

**Shot details.** Write lines "Label: value", alone in their paragraph (one per line with
Shift+Enter, or one per paragraph):

```
Camera: Fujifilm X-T5
Lens: 35mm f/1.4
Aperture: f/2
Shutter: 1/250
ISO: 400
Place: Lisbon
Taken: May 2026
```

Known labels: Camera (or Body), Lens, Focal length (or Focal), Aperture (or F-stop), Shutter (or
Shutter speed, Exposure), ISO, Film, Place (or Location, Where), Taken (or Date taken, Shot on). The
photo page shows them as a "Shot details" list in this order and hides those paragraphs in the text. A
paragraph that mixes them with other text stays in the text as written.

**Prints and sessions.** Publish a page with the address name `prints` (or `booking`, `book`, or
`contact` as the last resort). Its title and excerpt become a band with a button at the foot of the
home page and of every photo page. Without such a page there is no band.

## What it shows

| Where | What |
|---|---|
| Home, page 1 | The newest post with a picture as a full-width lead photo with its title, the site title and tagline, the text of a published page with the address name `home`, the collections ("All" and the ten categories with the most posts), the photo wall of the other posts, newer/older links and the prints band. |
| Home, page 2 and on | The photo wall with newer/older links. |
| Photo (post) | The featured image (or the first image) uncropped on a dark stage, the collection, title, excerpt, shot details with the date and tags, the story (every core block), plugin content, comments, up to four more photos of the same collection and the prints band. |
| Page | Title, excerpt, picture and blocks (no shot details, comments or more photos). Good for "About" and "Prints" (add a form block). |
| Category | The collections with this one marked, its description and its photo wall. |
| Tag, archive | Heading and the photo wall. |
| Search | A search form that works without JavaScript, and the results as a list. |
| 404 | A short message, a search form and a link home. |

A post without a picture gets a lettered tile (its initials). How many photos a page shows is
Settings → Reading "posts per page".

Members-only posts show a sign-in box to visitors who are not signed in (and no shot details). A
visual-editor layout (Admin → Theme Builder, or a post's own design) replaces the post body.

## The photo viewer

On a photo page every picture (the lead photo, image blocks and gallery pictures) is a button that
opens it full screen. Previous / Next and the left and right arrow keys step through the photos of the
page, "Photo 2 of 5" is read out, Escape or Close shuts the viewer and focus goes back to the photo. It
is a plain `<dialog>` built by `public/loupe/lightbox.js` (no network, no HTML strings). Without
JavaScript the pictures stay plain pictures.

## Settings it uses

- **Settings → General:** site title (header and home heading), tagline (the line under it), logo
  (shown instead of the title in the header), primary colour (links, buttons and the chosen
  collection; adjusted for contrast in light and dark mode; Mayo's default blue keeps Loupe's own
  rust), font (Settings → Appearance; the default is the device's system font).
- **Menus:** the `header` menu (items with children open as a small submenu). Without one, the
  header shows "Photos" and "Search". The `footer` menu goes in the footer.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, labelled navigation for the menu and the collections (the current one
marked for screen readers), visible focus outlines, menus that work with the keyboard and without
JavaScript, 4.5:1 contrast for text and links in both colour schemes, and the small zoom on wall
pictures only when the visitor allows motion. Wall pictures are decorative copies of the title link, so
screen readers and the keyboard skip them; the photo on a photo page keeps its alt text, so write one.
The viewer is a modal dialog with labelled buttons and keyboard control.

## Shared files

`components/shared/`, `pages/[...slug].astro` and `public/loupe/loupe.js` are copies of the free themes
kit in `free-themes/_shared`: change them there and run `node scripts/free-themes-sync.mjs` (see its
README). `public/loupe/lightbox.js` is Loupe's own.

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
