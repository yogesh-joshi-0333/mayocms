// @ts-check
/**
 * Image Gallery.
 *
 * - Photos (picture from the Media library, description for screen readers, caption, album, order) and albums
 *   (title, address name, description, cover, order) are the plugin's own models, edited on Mayo's own model
 *   screens under Admin → Gallery with the media picker.
 * - `[gallery]`, `[gallery album="summer-fair" limit="6"]` (also as an editor block) show photos in a post or page;
 *   `/gallery` lists the albums (and photos without an album), `/gallery/<album>` shows one album.
 * - Themes get the same HTML with `getPluginPart('mayo-gallery', 'gallery', args)` and plain data with
 *   `getPluginData('mayo-gallery', 'photos' | 'albums', query)`.
 * Only pictures from this site's own /uploads/ are shown (Mayo drops any other image address too). All text is
 * escaped here, and Mayo sanitises the output again. No scripts: each picture links to its full-size file.
 */

const MAX_ITEMS = 200;
const DEFAULT_LIMIT = 12;

/** @param {unknown} v */
function html(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** "6" -> 6; missing, bad or out of range -> fallback. @param {unknown} v @param {number} fallback */
function count(v, fallback) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_ITEMS) : fallback;
}

/** A picture from this site's Media library (`/uploads/...`), else null. @param {unknown} v */
function localImage(v) {
  const src = String(v ?? '').trim();
  return /^\/uploads\/[^\s"'<>?#\\]+$/.test(src) && !src.split('/').includes('..') ? src : null;
}

/** Lower order first, then oldest first (records without an order go last). @param {Array<Record<string, unknown>>} items */
function ordered(items) {
  const pos = (/** @type {Record<string, unknown>} */ r) => (typeof r.position === 'number' ? r.position : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => pos(a) - pos(b) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
}

/** @param {Record<string, unknown>} album */
function albumUrl(album) {
  return `/gallery/${encodeURIComponent(String(album.slug || album.id))}`;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {'album' | 'photo'} model */
    const all = async (model) => {
      const out = [];
      // One list call gives 100 records at most.
      for (let page = 1; out.length < MAX_ITEMS; page++) {
        const { items } = await ctx.models.list(model, { limit: 100, page, sort: 'created_at' });
        out.push(...items);
        if (items.length < 100) break;
      }
      return ordered(out);
    };

    /** Album by address name, id or title (case does not matter), else undefined. @param {unknown} key */
    const findAlbum = async (key) => {
      const k = String(key ?? '').trim().toLowerCase().slice(0, 200);
      if (!k) return undefined;
      return (await all('album')).find((a) => String(a.slug ?? '').toLowerCase() === k || String(a.id) === k || String(a.title ?? '').trim().toLowerCase() === k);
    };

    /** Photos with a local picture, of one album (or all), in order. @param {{ album?: unknown, limit?: unknown }} args */
    const photos = async (args = {}) => {
      const wanted = String(args.album ?? '').trim();
      const album = wanted ? await findAlbum(wanted) : undefined;
      if (wanted && !album) return [];
      const items = (await all('photo')).filter((p) => localImage(p.image) && (!album || String(p.album ?? '') === String(album.id)));
      return items.slice(0, count(args.limit, wanted ? MAX_ITEMS : DEFAULT_LIMIT));
    };

    /** @param {Record<string, unknown>} p */
    const photoHtml = (p) => {
      const src = html(localImage(p.image));
      const caption = String(p.caption ?? '').trim();
      return (
        `<figure class="mayo-gallery-item"><a href="${src}"><img src="${src}" alt="${html(String(p.alt ?? '').trim())}"></a>` +
        `${caption ? `<figcaption>${html(caption)}</figcaption>` : ''}</figure>`
      );
    };

    /** @param {Record<string, unknown>} args */
    const galleryPart = async (args) => (await photos(args)).map(photoHtml).join('');

    /** Album cover: its own picture, else its first photo. @param {Record<string, unknown>} album @param {Array<Record<string, unknown>>} list */
    const coverOf = (album, list) => localImage(album.cover) ?? localImage(list.find((p) => String(p.album ?? '') === String(album.id))?.image);

    // ---- In posts and pages ------------------------------------------------------------------------
    ctx.shortcodes.add('gallery', ({ attrs }) => galleryPart(attrs));

    const pageOn = async () => String((await ctx.options.get('gallery_page')) ?? 'true') === 'true';
    const pageTitle = async () => String((await ctx.options.get('gallery_title')) ?? '').trim().slice(0, 80) || 'Gallery';

    // ---- /gallery: every album, then photos without an album --------------------------------------
    ctx.site.page('/gallery', async () => {
      if (!(await pageOn())) return { title: 'Not found', html: '', status: 404 };
      const title = await pageTitle();
      const [albums, list] = await Promise.all([all('album'), all('photo')]);
      const shown = list.filter((p) => localImage(p.image));
      const albumHtml = albums
        .map((a) => {
          const cover = coverOf(a, shown);
          const n = shown.filter((p) => String(p.album ?? '') === String(a.id)).length;
          const label = `${html(a.title)} (${n} ${n === 1 ? 'photo' : 'photos'})`;
          const picture = cover ? `<a href="${albumUrl(a)}"><img src="${html(cover)}" alt="${html(a.title)}"></a>` : '';
          return `<figure class="mayo-gallery-item mayo-gallery-album">${picture}<figcaption><a href="${albumUrl(a)}">${label}</a></figcaption></figure>`;
        })
        .join('');
      const loose = shown.filter((p) => !p.album || !albums.some((a) => String(a.id) === String(p.album)));
      if (!albumHtml && !loose.length) return { title, html: '<p>No photos yet.</p>' };
      const more = loose.length ? `${albumHtml ? '<h2>More photos</h2>' : ''}${loose.map(photoHtml).join('')}` : '';
      return { title, html: albumHtml + more };
    });

    // ---- /gallery/<album> ---------------------------------------------------------------------------
    ctx.site.page('/gallery/:album', async ({ params }) => {
      if (!(await pageOn())) return { title: 'Not found', html: '', status: 404 };
      const album = await findAlbum(decodeURIComponent(String(params.album ?? '')));
      if (!album) return { title: 'Not found', html: '<p>There is no such album. <a href="/gallery">All albums</a></p>', status: 404 };
      const list = await photos({ album: album.id });
      const description = String(album.description ?? '').trim();
      const intro = description ? `<p>${html(description).replace(/\r?\n/g, '<br>')}</p>` : '';
      const body = list.length ? list.map(photoHtml).join('') : '<p>No photos in this album yet.</p>';
      return { title: String(album.title), html: `${intro}${body}<p><a href="/gallery">All albums</a></p>` };
    });

    // ---- For themes ---------------------------------------------------------------------------------
    ctx.site.part('gallery', ({ query }) => galleryPart(query ?? {}));
    ctx.site.data('photos', async ({ query }) =>
      (await photos(query ?? {})).map((p) => ({
        src: String(localImage(p.image)),
        alt: String(p.alt ?? ''),
        caption: p.caption ? String(p.caption) : null,
        album: p.album ? String(p.album) : null,
      }))
    );
    ctx.site.data('albums', async () => {
      const [albums, list] = await Promise.all([all('album'), all('photo')]);
      const shown = list.filter((p) => localImage(p.image));
      return albums.map((a) => ({
        id: String(a.id),
        title: String(a.title),
        url: albumUrl(a),
        description: a.description ? String(a.description) : null,
        cover: coverOf(a, shown),
        photos: shown.filter((p) => String(p.album ?? '') === String(a.id)).length,
      }));
    });
  },
};
