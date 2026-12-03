// @ts-check
/**
 * Mayo SEO: the SEO tags Mayo does not print itself (Mayo already prints description, Open Graph
 * and the main Twitter card tags). Output goes to the `head` slot, which only accepts
 * <meta name|property content> tags; Mayo sanitises it again.
 */

/** @param {unknown} v */
function clean(v) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 300);
}

/** @param {string} v */
function attr(v) {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** @param {'name'|'property'} kind @param {string} key @param {string} value */
function meta(kind, key, value) {
  return value ? `<meta ${kind}="${key}" content="${attr(value)}">` : '';
}

/** @param {string} v */
function handle(v) {
  const h = clean(v).replace(/^https?:\/\/(www\.)?(twitter|x)\.com\//i, '');
  if (!h) return '';
  return /^@?[A-Za-z0-9_]{1,15}$/.test(h) ? (h.startsWith('@') ? h : `@${h}`) : '';
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.site.render('head', async (context) => {
      const get = async (/** @type {string} */ key) => clean(await ctx.options.get(key));
      const [google, bing, yandex, pinterest, twSite, twCreator, fbApp, fbPublisher, themeColor, noindexSearch] = await Promise.all([
        get('google_verification'),
        get('bing_verification'),
        get('yandex_verification'),
        get('pinterest_verification'),
        get('twitter_site'),
        get('twitter_creator'),
        get('facebook_app_id'),
        get('facebook_publisher'),
        get('theme_color'),
        ctx.options.get('noindex_search'),
      ]);
      const out = [
        meta('name', 'google-site-verification', google),
        meta('name', 'msvalidate.01', bing),
        meta('name', 'yandex-verification', yandex),
        meta('name', 'p:domain_verify', pinterest),
        meta('name', 'twitter:site', handle(twSite)),
        meta('name', 'twitter:creator', handle(twCreator)),
        meta('property', 'fb:app_id', /^\d{5,20}$/.test(fbApp) ? fbApp : ''),
        meta('property', 'article:publisher', /^https:\/\/(www\.)?facebook\.com\//i.test(fbPublisher) ? fbPublisher : ''),
        meta('name', 'theme-color', /^#[0-9a-f]{3,8}$/i.test(themeColor) ? themeColor : ''),
      ];
      // Search result pages (/search?q=…) are thin content: keep them out of search engines (default on).
      const isSearch = context.path === '/search' || context.path.startsWith('/search/');
      if (isSearch && String(noindexSearch ?? 'true') !== 'false') out.push(meta('name', 'robots', 'noindex, follow'));
      return out.filter(Boolean).join('');
    });
  },
};
