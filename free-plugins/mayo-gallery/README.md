# Image Gallery (free Mayo plugin, MIT)

Photo albums for your Mayo site: pick pictures from the Media library, group them in albums and show them in posts, pages, on `/gallery` and in themes.

## What it does

- **Admin → Gallery → Photos**: the picture (the **Choose** button opens Mayo's media picker), a short description of what it shows (read out to blind visitors, required), an optional caption, an optional album and an order number.
- **Admin → Gallery → Albums**: title, an optional address name (`summer-fair` gives `/gallery/summer-fair`), a description, an optional cover picture (else the first photo) and an order number.
- **In posts and pages**: add **Plugin block → Gallery** in the editor, or write a shortcode as its own paragraph:
  - `[gallery]`: the first 12 photos; `[gallery limit="6"]`.
  - `[gallery album="summer-fair"]`: every photo of one album (by address name or title).
- **`/gallery`**: every album with its cover and number of photos, then the photos that are in no album. **`/gallery/<album>`**: one album with its description. Turn both off or rename the page in the plugin settings.
- **For theme authors** (`mayocms/theme`):
  - `getPluginPart('mayo-gallery', 'gallery', { album, limit })` returns ready, sanitised HTML (`''` when the plugin is off or there is nothing to show).
  - `getPluginData('mayo-gallery', 'photos', { album, limit })` returns `[{ src, alt, caption, album }]`, `getPluginData('mayo-gallery', 'albums')` returns `[{ id, title, url, description, cover, photos }]` (`null` when the plugin is off). Print the strings escaped.

Each picture is a `<figure class="mayo-gallery-item">` with the image linking to its full-size file and an optional `<figcaption>`; album tiles also have the class `mayo-gallery-album`. The default theme lays them out three per row (one per row on phones); style `figure.mayo-gallery-item` in your own theme. Images load lazily. No scripts, no cookies, no outside service.

## Set up

1. Admin → Plugins → upload `mayo-gallery.zip` and approve its permissions.
2. Upload pictures in **Media**.
3. Add albums and photos under **Gallery**, then put the block in a page or add `/gallery` to a menu.

## Permissions

| Permission | Why |
|---|---|
| `models:own` | its own photo and album tables |
| `shortcodes` | the `[gallery]` shortcode and editor block |
| `site:pages` | the `/gallery` and `/gallery/<album>` pages |
| `site:data` | the HTML part and data for themes |
| `options:own` | its settings |
| `admin:page` | the settings form and the help page in the admin |

## Limits

- Only pictures from this site's own Media library (`/uploads/...`) are shown. Pictures kept on S3 or another site are left out: Mayo only lets plugins show images from the site itself.
- Themes must render plugin HTML with `sanitizeHtml(html, { images: true })` to keep the pictures (Mayo's default theme does). `renderContent()` leaves images out, as for every block.
- At most 200 photos and 200 albums are read; `[gallery]` without an album shows 12 unless `limit` says otherwise.
- The admin screens follow the model permissions (`model:mayo_gallery_photo:*`, `model:mayo_gallery_album:*`).
- Deactivating keeps the photos and albums; deleting the plugin asks whether to keep the data. The picture files stay in Media.
