/**
 * One slug helper for posts, pages, terms, menus and imports (QA U5).
 *
 * Decision: addresses stay plain Latin letters, digits and hyphens, because every route, sitemap,
 * feed, redirect and theme in Mayo expects `[a-z0-9-]`. Gujarati and Hindi/Marathi (Devanagari)
 * letters are written in Latin letters ("તાજી બ્રેડ" -> "taji-bred"); accents are dropped
 * ("Café" -> "cafe"). Any other script or emoji has no Latin form here, so the caller's
 * fallback is used instead of a number picked from the clock.
 */

const CONSONANT: Record<string, string> = {
  क: 'k', ख: 'kh', ग: 'g', घ: 'gh', ङ: 'n', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ञ: 'n',
  ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n',
  प: 'p', फ: 'f', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', ळ: 'l', व: 'v',
  श: 'sh', ष: 'sh', स: 's', ह: 'h',
};
const VOWEL: Record<string, string> = {
  अ: 'a', आ: 'a', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o', ऍ: 'e',
};
const MATRA: Record<string, string> = {
  'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e',
};
const SIGN: Record<string, string> = { 'ं': 'n', 'ँ': 'n', 'ः': 'h', 'ॐ': 'om' };
const VIRAMA = '्';
const NUKTA = '़';

/** Gujarati (U+0A80-0AFF) sits exactly 0x180 above the same letter in Devanagari (U+0900-097F). */
function toDevanagari(ch: string): string {
  const cp = ch.codePointAt(0)!;
  return cp >= 0x0a80 && cp <= 0x0aff ? String.fromCodePoint(cp - 0x180) : ch;
}

function romanizeIndic(input: string): string {
  const chars = Array.from(input, toDevanagari);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const cons = CONSONANT[ch];
    if (cons !== undefined) {
      out += cons;
      let next = chars[i + 1];
      if (next === NUKTA) next = chars[++i + 1];
      if (next === VIRAMA) { i++; continue; }
      if (next !== undefined && MATRA[next] !== undefined) continue; // the vowel sign replaces the inherent "a"
      const after = next === undefined ? '' : next;
      // Spoken Hindi and Gujarati drop the last "a" of a word (કમલ = kamal, not kamala).
      const endsWord = after === '' || !/[ऀ-ॿ]/.test(after) || SIGN[after] !== undefined;
      if (!endsWord) out += 'a';
      continue;
    }
    if (VOWEL[ch] !== undefined) out += VOWEL[ch];
    else if (MATRA[ch] !== undefined) out += MATRA[ch];
    else if (SIGN[ch] !== undefined) out += SIGN[ch];
    else if (ch >= '०' && ch <= '९') out += String(ch.charCodeAt(0) - 0x0966);
    else if (ch === VIRAMA || ch === NUKTA || ch === 'ऽ' || ch === '\u200c' || ch === '\u200d') continue;
    else out += ch;
  }
  return out;
}

/** Latin-only slug, or '' when nothing readable is left (the caller then picks its own fallback). */
export function slugifyText(text: string, maxLength = 120): string {
  const latin = romanizeIndic(String(text ?? ''))
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase();
  return latin.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLength).replace(/-+$/, '');
}

/**
 * A slug as another system stored it: WordPress keeps a Gujarati address
 * percent-encoded (`%e0%aa%a4...`) in `wp:post_name` and term nicenames, and
 * some exports carry the raw script or a whole permalink. Decode first, keep
 * only the last path segment of a URL, then slugify; when nothing readable is
 * left, slugify the fallback text (the title or term name) instead. Returns
 * '' only when both are unreadable, so the caller picks its own fallback.
 */
export function slugifyImportedSlug(raw: string | null | undefined, fallbackText = ''): string {
  let text = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      const segments = new URL(text).pathname.split('/').filter(Boolean);
      text = segments[segments.length - 1] ?? '';
    } catch {
      // not really a URL; slugify what is there
    }
  }
  if (text.includes('%')) {
    try {
      text = decodeURIComponent(text);
    } catch {
      // Broken encoding: the hex fragments are not a readable address, use the fallback.
      text = '';
    }
  }
  return slugifyText(text, 200) || slugifyText(fallbackText, 200);
}
