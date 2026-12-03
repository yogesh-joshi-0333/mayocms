// @ts-check
/**
 * Social Share: plain share links after a post's content (`post:after-content` slot).
 * No scripts and no third-party requests until a visitor clicks a link.
 */

/** @param {string} v */
function html(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** @type {Record<string, { label: string; href: (url: string, title: string) => string }>} */
const NETWORKS = {
  x: { label: 'X', href: (u, t) => `https://x.com/intent/post?url=${u}&text=${t}` },
  facebook: { label: 'Facebook', href: (u) => `https://www.facebook.com/sharer/sharer.php?u=${u}` },
  linkedin: { label: 'LinkedIn', href: (u) => `https://www.linkedin.com/sharing/share-offsite/?url=${u}` },
  whatsapp: { label: 'WhatsApp', href: (u, t) => `https://wa.me/?text=${t}%20${u}` },
  email: { label: 'Email', href: (u, t) => `mailto:?subject=${t}&body=${u}` },
};

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.site.render('post:after-content', async (context) => {
      if (!context.post) return '';
      const onPages = String((await ctx.options.get('on_pages')) ?? 'false') === 'true';
      if (context.post.type === 'page' && !onPages) return '';
      const label = String((await ctx.options.get('label')) ?? '').trim() || 'Share this';
      const wanted = String((await ctx.options.get('networks')) ?? 'x, facebook, linkedin, whatsapp, email')
        .split(',')
        .map((n) => n.trim().toLowerCase())
        .filter((n) => n in NETWORKS);
      if (wanted.length === 0) return '';
      const url = encodeURIComponent(context.url);
      const title = encodeURIComponent(context.post.title);
      // URL parts are percent-encoded (no quotes or angle brackets); Mayo escapes the attribute itself.
      const items = wanted.map((n) => `<li><a href="${NETWORKS[n].href(url, title)}">${NETWORKS[n].label}</a></li>`).join('');
      return `<h3>${html(label.slice(0, 60))}</h3><ul>${items}</ul>`;
    });
  },
};
