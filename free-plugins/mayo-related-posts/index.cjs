// @ts-check
/**
 * Related Posts: after a post's content, a short list of other published posts of the same type,
 * ranked by words they share with this post's title (then newest first).
 */

const STOP = new Set(['the', 'and', 'for', 'with', 'you', 'your', 'how', 'why', 'what', 'are', 'our', 'from', 'that', 'this', 'into', 'more', 'than', 'a', 'an', 'of', 'to', 'in', 'on', 'is', 'we']);

/** @param {string} title */
function words(title) {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9À-￿]+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
  );
}

/** @param {string} v */
function html(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.site.render('post:after-content', async (context) => {
      const post = context.post;
      if (!post || post.type === 'page') return '';
      const count = Math.min(Math.max(parseInt(String((await ctx.options.get('count')) ?? '3'), 10) || 3, 1), 6);
      const heading = String((await ctx.options.get('heading')) ?? '').trim() || 'Related posts';
      const candidates = (await ctx.posts.list({ type: post.type, limit: 50 })).filter((p) => p.id !== post.id);
      if (candidates.length === 0) return '';
      const mine = words(post.title);
      const ranked = candidates
        .map((p, index) => ({ p, index, score: [...words(p.title)].filter((w) => mine.has(w)).length }))
        .sort((a, b) => b.score - a.score || a.index - b.index)
        .slice(0, count);
      const base = post.type === 'post' ? '/post/' : `/${post.type}/`;
      const items = ranked.map(({ p }) => `<li><a href="${html(base + encodeURIComponent(p.slug))}">${html(p.title)}</a></li>`).join('');
      return `<h3>${html(heading.slice(0, 80))}</h3><ul>${items}</ul>`;
    });
  },
};
