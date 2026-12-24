// @ts-check
/**
 * Notice Bar: a short notice at the top of every public page (`body:start` slot), with an optional link,
 * a colour and an optional date window. Plain escaped HTML styled by `assets/notice-bar.css`; no scripts.
 * Public pages are cached for up to 10 minutes, so a start or end date takes effect within that time.
 */

/** @type {Record<string, string>} */
const DEFAULTS = { message: '', link_url: '', link_label: 'Learn more', style: 'info', starts: '', ends: '', home_only: 'false' };
const STYLES = ['info', 'success', 'warning'];
const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {string} v */
function html(v) {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * A page of this site (`/sale`, not `//host`) or an absolute http(s) address; anything else is no link.
 * @param {string} raw
 */
function safeLink(raw) {
  const url = raw.trim();
  if (!url) return '';
  if (url.startsWith('/')) return /^\/(?![/\\])[^\s\\"<>]*$/.test(url) ? url : '';
  // A regular expression, not `new URL()`: the plugin sandbox has no URL global.
  return /^https?:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?([/?#][^\s\\"<>]*)?$/i.test(url) ? url : '';
}

/**
 * Start of a `YYYY-MM-DD` day in UTC as a time, null for empty, NaN for a value that is not such a date.
 * @param {string} raw
 */
function dayStart(raw) {
  const value = raw.trim();
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return NaN;
  const time = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Date.UTC rolls 2026-02-31 over to March: such a day does not exist.
  return new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

/**
 * Whether `now` is inside the owner's window. A date that cannot be read hides the bar, so a typo never
 * shows a sale notice early or keeps it up for ever.
 * @param {string} starts
 * @param {string} ends
 * @param {number} now
 */
function inWindow(starts, ends, now) {
  const from = dayStart(starts);
  const until = dayStart(ends);
  if (Number.isNaN(from) || Number.isNaN(until)) return false;
  if (from !== null && now < from) return false;
  if (until !== null && now >= until + DAY_MS) return false;
  return true;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    /** @param {string} key */
    const setting = async (key) => {
      const value = await ctx.options.get(key);
      return value === undefined || value === null ? DEFAULTS[key] : String(value);
    };

    ctx.site.render('body:start', async (context) => {
      const message = (await setting('message')).trim().replace(/\s+/g, ' ').slice(0, 300);
      if (!message) return '';
      if ((await setting('home_only')) === 'true' && context.path !== '/') return '';
      if (!inWindow(await setting('starts'), await setting('ends'), Date.now())) return '';
      const style = STYLES.includes(await setting('style')) ? await setting('style') : 'info';
      const href = safeLink(await setting('link_url'));
      const label = (await setting('link_label')).trim().slice(0, 60) || DEFAULTS.link_label;
      const link = href ? ` <a href="${html(href)}">${html(label)}</a>` : '';
      return `<span class="mayo-notice-bar mayo-notice-bar--${style}"><span class="mayo-notice-bar__text">${html(message)}</span>${link}</span>`;
    });
  },
};
