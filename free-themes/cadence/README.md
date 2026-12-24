# Cadence

A free podcast theme for Mayo (MIT) with a built-in audio player. The latest episode with its player
sits on the front page, earlier episodes follow as a list (each with its own player), and every episode
page has the player, the episode number, season and length, and the show notes. It plays **MP3 and M4A
files uploaded to Mayo's media library** (Admin → Media). It follows the visitor's light or dark
setting, uses only the fonts already on the device and loads nothing from another site.

Source: `free-themes/cadence` in the Mayo repo.

## Install

1. Zip this folder (the ZIP holds `theme.json` at its top level) and upload it in **Admin → Themes**,
   or install it from **Admin → Marketplace → Themes** once it is listed there.
2. Click **Activate**. Mayo builds the theme on activation (it takes a minute on a small server).

## Publish an episode

1. Upload the MP3 or M4A in **Admin → Media**. Mayo checks the file itself (not only its name), so a
   disguised file is refused. The size limit is `MAX_AUDIO_UPLOAD_SIZE_MB`.
2. Write a normal **post**. Add a link to the uploaded file as a line of its own (select the text, add
   the link, paste the file's address), or add a button block with the file's address. The **first** such
   link is the player; the line itself is not repeated in the text. Only files from this site's own
   `/uploads/` that end in `.mp3`, `.m4a` or `.mp4` are played; any other address is shown as a normal
   link.
3. Optional lines, each alone in its paragraph, shown beside the player and left out of the text:
   `Episode: 12`, `Season: 2`, `Duration: 42 min` (also `Length:` / `Runtime:`).
4. The excerpt is the short description in lists. Everything else is the show notes.

Instead of a link, a post can also carry the file address in a custom field named `audio`.

## Pages it uses

| Page | How it is read |
|---|---|
| `home` | Its featured image is the show's cover art; its text is shown as "About the show" on the front page. |
| `subscribe` | Every `https://` or `http://` link on it becomes a "Listen on" button in the front-page header (Apple Podcasts, Spotify, your RSS feed, ...). Other links are left out. |

A part whose page is missing is left out. The site title is the show's name and the tagline its
description.

## What it shows

| Where | What |
|---|---|
| Home | Show name, tagline, cover art, "Listen on" buttons, the latest episode with its player, the show text, earlier episodes with newer/older links. |
| Episode (post) | Categories, title, excerpt, number, season, date, length, author, the player and a download link, cover, show notes, tags, plugin content, comments. |
| Category, tag, archive, search, 404 | Heading and episode list (search without players), newer/older links, a search form that works without JavaScript. |

## Security

The player is the browser's own `<audio controls>`; nothing plays by itself and nothing is preloaded.
Mayo's content security policy only lets audio come from the site itself (`media-src 'self'`), and
the theme refuses any audio address that is not an upload of this site.

## Settings it uses

- **Settings → General:** site title, tagline, logo (shown instead of the title in the header),
  primary colour (links and buttons; adjusted for contrast in light and dark mode; Mayo's default
  blue keeps Cadence's own red), font (Settings → Appearance).
- **Menus:** the `header` menu (items with children open as a small submenu) and the `footer` menu.
- **Footer text:** Settings → footer text replaces the copyright line.
- **Forms:** a form with the address name `newsletter` and an email field shows a sign-up box in the
  footer.

## Accessibility

Skip link, one `h1` per page, visible focus outlines, a labelled player with keyboard controls,
menus that work with the keyboard and without JavaScript, 4.5:1 contrast for text and links in both
colour schemes, and no motion. The script (`public/cadence/cadence.js`, forms and comments) is
optional; everything else works without it.

## Shared files

`components/shared/`, `pages/[...slug].astro`, `public/cadence/cadence.js` and `public/cadence/plugins.css` are
copies of the free themes kit in `free-themes/_shared`: change them there and run
`node scripts/free-themes-sync.mjs`.

## Licence

MIT, see `LICENSE`. Own design and code, written for Mayo.
