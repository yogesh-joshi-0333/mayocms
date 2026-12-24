// @ts-check
/**
 * FAQ and Testimonials.
 *
 * - Questions (question, answer, topic, order) and testimonials (quote, name, role, order) are the plugin's own
 *   models, edited on Mayo's own model screens under Admin → FAQ.
 * - `[faq]`, `[faq topic="Shipping" limit="5"]` and `[testimonials limit="3"]` (also as editor blocks) show them in a
 *   post or page; `/faq` lists every question grouped by topic.
 * - Themes get the same HTML with `getPluginPart('mayo-faq', 'faq' | 'testimonials', args)` and plain data with
 *   `getPluginData('mayo-faq', 'faq' | 'testimonials', query)`.
 * All text is escaped here, and Mayo sanitises the output again.
 */

const MAX_ITEMS = 100;

/** @param {unknown} v */
function html(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Plain text with blank lines -> paragraphs, single line breaks -> <br>. @param {unknown} v */
function paragraphs(v) {
  return String(v ?? '')
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${html(p).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

/** "3" -> 3; missing, bad or out of range -> fallback. @param {unknown} v @param {number} fallback */
function count(v, fallback) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_ITEMS) : fallback;
}

/** @param {unknown} v */
function topicOf(v) {
  return String(v ?? '').trim().slice(0, 80);
}

/** Lower order first, then oldest first (records without an order go last). @param {Array<Record<string, unknown>>} items */
function ordered(items) {
  const pos = (/** @type {Record<string, unknown>} */ r) => (typeof r.position === 'number' ? r.position : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => pos(a) - pos(b) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {'question' | 'testimonial'} model */
    const all = async (model) => ordered((await ctx.models.list(model, { limit: MAX_ITEMS, sort: 'created_at' })).items);

    /** @param {{ topic?: unknown, limit?: unknown }} args */
    const questions = async (args = {}) => {
      const topic = topicOf(args.topic).toLowerCase();
      const items = (await all('question')).filter((q) => !topic || topicOf(q.topic).toLowerCase() === topic);
      return items.slice(0, count(args.limit, MAX_ITEMS));
    };
    /** @param {{ limit?: unknown }} args */
    const testimonials = async (args = {}) => (await all('testimonial')).slice(0, count(args.limit, 3));

    /** @param {Array<Record<string, unknown>>} items @param {string} heading */
    const faqHtml = (items, heading = 'h3') =>
      items.map((q) => `<${heading}>${html(q.question)}</${heading}>${paragraphs(q.answer)}`).join('');

    /** @param {Array<Record<string, unknown>>} items */
    const testimonialsHtml = (items) =>
      items
        .map((t) => {
          const who = `<strong>${html(t.name)}</strong>${t.role ? `, ${html(t.role)}` : ''}`;
          return `<blockquote>${paragraphs(t.quote)}<p>${who}</p></blockquote>`;
        })
        .join('');

    /** @param {Record<string, unknown>} args */
    const faqPart = async (args) => {
      const items = await questions(args);
      return items.length ? `<div class="mayo-faq">${faqHtml(items)}</div>` : '';
    };
    /** @param {Record<string, unknown>} args */
    const testimonialsPart = async (args) => {
      const items = await testimonials(args);
      return items.length ? `<div class="mayo-testimonials">${testimonialsHtml(items)}</div>` : '';
    };

    // ---- In posts and pages ------------------------------------------------------------------------
    ctx.shortcodes.add('faq', ({ attrs }) => faqPart(attrs));
    ctx.shortcodes.add('testimonials', ({ attrs }) => testimonialsPart(attrs));

    // ---- /faq ---------------------------------------------------------------------------------------
    ctx.site.page('/faq', async () => {
      if (String((await ctx.options.get('faq_page')) ?? 'true') !== 'true') return { title: 'Not found', html: '', status: 404 };
      const title = String((await ctx.options.get('faq_title')) ?? '').trim().slice(0, 80) || 'Frequently asked questions';
      const items = await questions();
      if (!items.length) return { title, html: '<p>No questions yet.</p>' };
      /** @type {Map<string, Array<Record<string, unknown>>>} */
      const groups = new Map();
      for (const q of items) {
        const topic = topicOf(q.topic);
        groups.set(topic, [...(groups.get(topic) ?? []), q]);
      }
      const untitled = groups.get('') ?? [];
      groups.delete('');
      const body = [...groups].map(([topic, list]) => `<h2>${html(topic)}</h2>${faqHtml(list)}`).join('');
      // Questions without a topic come first, without a heading of their own.
      return { title, html: faqHtml(untitled) + body };
    });

    // ---- For themes ---------------------------------------------------------------------------------
    ctx.site.part('faq', ({ query }) => faqPart(query ?? {}));
    ctx.site.part('testimonials', ({ query }) => testimonialsPart(query ?? {}));
    ctx.site.data('faq', async ({ query }) =>
      (await questions(query ?? {})).map((q) => ({ question: String(q.question), answer: String(q.answer), topic: topicOf(q.topic) || null }))
    );
    ctx.site.data('testimonials', async ({ query }) =>
      (await testimonials(query ?? {})).map((t) => ({ quote: String(t.quote), name: String(t.name), role: t.role ? String(t.role) : null }))
    );
  },
};
