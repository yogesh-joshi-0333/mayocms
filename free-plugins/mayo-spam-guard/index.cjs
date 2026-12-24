// @ts-check
/**
 * Spam Guard.
 *
 * Runs on Mayo's `pre_comment_approved` filter: every new comment is checked before it is saved, against the
 * owner's own lists, with no outside service. Mayo never passes the commenter's email or IP address.
 * - A spam word or phrase in the name or the text -> `spam`.
 * - A web address in the name (setting, on by default) -> `spam`.
 * - More links than allowed (default 2) -> `pending`, or `spam` when the owner chose that.
 * - A hold word or phrase -> `pending`.
 * The plugin only makes a status stricter (approved -> pending -> spam), never looser. Signed-in users are not
 * checked unless the owner turns that off. Words match whole words, case and accents as typed do not matter.
 */

const MAX_WORDS = 500;
const MAX_WORD_LENGTH = 100;
const DEFAULT_MAX_LINKS = 2;
const RANK = { approved: 0, pending: 1, spam: 2 };

/** Lower case, same letters for full-width forms, single spaces. @param {unknown} v */
function normal(v) {
  return String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The owner's list (one per line, or comma separated) as clean, unique entries. @param {unknown} v */
function wordList(v) {
  const seen = new Set();
  for (const line of String(v ?? '').split(/[\n,]/)) {
    const w = normal(line);
    if (w && w.length <= MAX_WORD_LENGTH) seen.add(w);
    if (seen.size >= MAX_WORDS) break;
  }
  return [...seen];
}

/** @param {string} s */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when one entry appears as a whole word or phrase in the text. @param {string} text @param {string[]} words */
function hasWord(text, words) {
  return words.some((w) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(w)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(text));
}

/** Web addresses in the text: http(s)://, www. and bare domains with a common top-level domain. @param {string} text */
function linkCount(text) {
  const found = text.match(/\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|net|org|info|biz|ru|cn|xyz|top|io|co|online|site|shop)\b(?:\/\S*)?/giu);
  return found ? found.length : 0;
}

/** "3" -> 3; missing or bad -> fallback. @param {unknown} v @param {number} fallback */
function wholeNumber(v, fallback) {
  if (v === null || v === undefined || String(v).trim() === '') return fallback;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000) : fallback;
}

/** @param {unknown} v @param {boolean} fallback */
function onOff(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  return String(v) === 'true';
}

/**
 * The verdict for one comment, or null when nothing was found.
 * @param {{ authorName?: unknown, content?: unknown }} c
 * @param {{ spamWords: string[], holdWords: string[], maxLinks: number, linksSpam: boolean, nameLinks: boolean }} rules
 * @returns {'spam' | 'pending' | null}
 */
function check(c, rules) {
  const name = normal(c.authorName);
  const text = normal(c.content);
  if (hasWord(name, rules.spamWords) || hasWord(text, rules.spamWords)) return 'spam';
  if (rules.nameLinks && linkCount(name) > 0) return 'spam';
  if (linkCount(text) > rules.maxLinks) return rules.linksSpam ? 'spam' : 'pending';
  if (hasWord(name, rules.holdWords) || hasWord(text, rules.holdWords)) return 'pending';
  return null;
}

/** @type {import('mayocms/plugin').MayoPlugin} */
module.exports = {
  register(ctx) {
    ctx.filters.on('pre_comment_approved', async (status, c) => {
      const current = status === 'approved' || status === 'pending' || status === 'spam' ? status : 'pending';
      if (current === 'spam') return current;
      const comment = /** @type {{ authorName?: unknown, content?: unknown, userId?: unknown }} */ (c ?? {});
      if (comment.userId && onOff(await ctx.options.get('trust_members'), true)) return current;
      const verdict = check(comment, {
        spamWords: wordList(await ctx.options.get('spam_words')),
        holdWords: wordList(await ctx.options.get('hold_words')),
        maxLinks: wholeNumber(await ctx.options.get('max_links'), DEFAULT_MAX_LINKS),
        linksSpam: onOff(await ctx.options.get('links_spam'), false),
        nameLinks: onOff(await ctx.options.get('name_links'), true),
      });
      return verdict && RANK[verdict] > RANK[current] ? verdict : current;
    });
  },
};
