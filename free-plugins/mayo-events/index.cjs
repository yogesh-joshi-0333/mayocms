// @ts-check
/**
 * Events calendar.
 *
 * - Events (title, start, optional end, all day, location, description, link, optional address name) are the plugin's
 *   own model, edited on Mayo's own model screens under Admin → Events.
 * - `/events` lists coming and running events grouped by month, `/events/past` the latest past ones, and
 *   `/event/<address name or id>` shows one event.
 * - `[events limit="5"]` (also an editor block) lists the next events in a post or page; themes get the same HTML with
 *   `getPluginPart('mayo-events', 'upcoming', { limit })` and plain data with `getPluginData('mayo-events', 'upcoming')`.
 * Dates are shown in the site's time zone (Settings → General). All text is escaped here, and Mayo sanitises it again.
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

/** A stored date (ISO string or Date) -> Date, or null. @param {unknown} v */
function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(/** @type {string} */ (v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Settings may hold a JSON-encoded string ("\"Asia/Kolkata\""). @param {unknown} v */
function settingText(v) {
  if (typeof v !== 'string') return '';
  try {
    const parsed = JSON.parse(v);
    return typeof parsed === 'string' ? parsed : v;
  } catch {
    return v;
  }
}

/** @param {string} tz */
function validZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

/** The event's public address: its address name when it has one, else its id. @param {Record<string, unknown>} e */
function eventPath(e) {
  return `/event/${encodeURIComponent(String(e.slug || e.id))}`;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    const zone = async () => validZone(settingText(await ctx.options.readCore('timezone')).trim() || 'UTC');
    const locale = () => {
      const l = String(ctx.i18n?.locale || 'en');
      try {
        new Intl.DateTimeFormat(l);
        return l;
      } catch {
        return 'en';
      }
    };

    /** Formatters for one render, in the site's time zone. */
    const formatters = async () => {
      const timeZone = await zone();
      const l = locale();
      const day = new Intl.DateTimeFormat(l, { timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      const time = new Intl.DateTimeFormat(l, { timeZone, hour: '2-digit', minute: '2-digit' });
      const month = new Intl.DateTimeFormat(l, { timeZone, month: 'long', year: 'numeric' });
      /** @param {Record<string, unknown>} e */
      const when = (e) => {
        const start = toDate(e.starts);
        if (!start) return '';
        const end = toDate(e.ends);
        const allDay = e.all_day === true || e.all_day === 1 || e.all_day === 'true';
        const startDay = day.format(start);
        if (allDay) {
          const endDay = end && end > start ? day.format(end) : startDay;
          return endDay === startDay ? startDay : `${startDay} – ${endDay}`;
        }
        if (!end || end <= start) return `${startDay}, ${time.format(start)}`;
        const endDay = day.format(end);
        return endDay === startDay
          ? `${startDay}, ${time.format(start)} – ${time.format(end)}`
          : `${startDay}, ${time.format(start)} – ${endDay}, ${time.format(end)}`;
      };
      return { when, month: (/** @type {Date} */ d) => month.format(d) };
    };

    /** Running and coming events, soonest first. @param {number} limit */
    const upcoming = async (limit = MAX_ITEMS) => {
      const now = new Date().toISOString();
      const [running, coming] = await Promise.all([
        ctx.models.list('event', { where: { 'starts.lt': now, 'ends.gte': now }, sort: 'starts', limit: MAX_ITEMS }),
        ctx.models.list('event', { where: { 'starts.gte': now }, sort: 'starts', limit: MAX_ITEMS }),
      ]);
      return [...running.items, ...coming.items].slice(0, limit);
    };

    /** Finished events, latest first. */
    const past = async () => {
      const now = Date.now();
      const { items } = await ctx.models.list('event', { where: { 'starts.lt': new Date(now).toISOString() }, sort: '-starts', limit: MAX_ITEMS });
      // Still running (end in the future) belongs on /events.
      return items.filter((e) => (toDate(e.ends)?.getTime() ?? 0) < now);
    };

    /** @param {Array<Record<string, unknown>>} items @param {(e: Record<string, unknown>) => string} when @param {string} heading */
    const listHtml = (items, when, heading = 'h3') =>
      items
        .map((e) => {
          const place = e.location ? ` · ${html(e.location)}` : '';
          return `<${heading}><a href="${html(eventPath(e))}">${html(e.title)}</a></${heading}><p>${html(when(e))}${place}</p>`;
        })
        .join('');

    /** @param {Record<string, unknown>} args */
    const upcomingPart = async (args) => {
      const items = await upcoming(count(args.limit, 5));
      if (!items.length) return '';
      const { when } = await formatters();
      return `<div class="mayo-events">${listHtml(items, when)}</div>`;
    };

    const pageTitle = async () => String((await ctx.options.get('events_title')) ?? '').trim().slice(0, 80) || 'Events';
    const pastOn = async () => String((await ctx.options.get('past_page')) ?? 'true') === 'true';

    // ---- In posts and pages ------------------------------------------------------------------------
    ctx.shortcodes.add('events', ({ attrs }) => upcomingPart(attrs));

    // ---- /events, /events/past, /event/<key> -------------------------------------------------------
    ctx.site.page('/events', async () => {
      const title = await pageTitle();
      const items = await upcoming();
      const pastLink = (await pastOn()) ? '<p><a href="/events/past">Past events</a></p>' : '';
      if (!items.length) return { title, html: `<p>No events coming up.</p>${pastLink}` };
      const { when, month } = await formatters();
      /** @type {Map<string, Array<Record<string, unknown>>>} */
      const groups = new Map();
      const now = new Date();
      for (const e of items) {
        const start = toDate(e.starts) ?? now;
        // A running event that began last month is listed under this month.
        const key = month(start < now ? now : start);
        groups.set(key, [...(groups.get(key) ?? []), e]);
      }
      const body = [...groups].map(([m, list]) => `<h2>${html(m)}</h2>${listHtml(list, when)}`).join('');
      return { title, html: body + pastLink };
    });

    ctx.site.page('/events/past', async () => {
      if (!(await pastOn())) return { title: 'Not found', html: '', status: 404 };
      const items = await past();
      const back = '<p><a href="/events">Coming events</a></p>';
      if (!items.length) return { title: 'Past events', html: `<p>No past events.</p>${back}` };
      const { when } = await formatters();
      return { title: 'Past events', html: listHtml(items, when, 'h2') + back };
    });

    ctx.site.page('/event/:key', async ({ params }) => {
      const key = String(params.key ?? '').slice(0, 200);
      const notFound = { title: 'Not found', html: '', status: 404 };
      if (!key) return notFound;
      const bySlug = /^[a-z0-9-]+$/.test(key) ? (await ctx.models.list('event', { where: { slug: key }, limit: 1 })).items[0] : undefined;
      const e = bySlug ?? (await ctx.models.get('event', key).catch(() => null));
      if (!e) return notFound;
      const { when } = await formatters();
      const parts = [`<p><strong>${html(when(e))}</strong></p>`];
      if (e.location) parts.push(`<p>${html(e.location)}</p>`);
      parts.push(paragraphs(e.description));
      if (typeof e.link === 'string' && /^https?:\/\//i.test(e.link)) parts.push(`<p><a href="${html(e.link)}">More information</a></p>`);
      parts.push('<p><a href="/events">All events</a></p>');
      return { title: String(e.title ?? 'Event').slice(0, 200), html: parts.join('') };
    });

    // ---- For themes ---------------------------------------------------------------------------------
    ctx.site.part('upcoming', ({ query }) => upcomingPart(query ?? {}));
    ctx.site.data('upcoming', async ({ query }) => {
      const items = await upcoming(count((query ?? {}).limit, 5));
      const { when } = await formatters();
      return items.map((e) => ({
        title: String(e.title ?? ''),
        starts: toDate(e.starts)?.toISOString() ?? null,
        ends: toDate(e.ends)?.toISOString() ?? null,
        allDay: e.all_day === true || e.all_day === 1 || e.all_day === 'true',
        when: when(e),
        location: e.location ? String(e.location) : null,
        path: eventPath(e),
      }));
    });
  },
};
