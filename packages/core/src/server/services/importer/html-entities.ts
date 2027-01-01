/**
 * @module services/importer/html-entities.ts
 * @description Turns the character codes of HTML text (`&eacute;`, `&#8217;`) into the characters themselves, for importers.
 * Only for text and for addresses that are checked afterwards: the result can hold `<`.
 */

/** The names of the characters 160 to 255, in order. */
const LATIN_1 = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo ' +
  'frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve ' +
  'Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ' +
  'ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

const NAMED = new Map<string, string>([
  ...LATIN_1.map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
  ...Object.entries({
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', lsaquo: '‹', rsaquo: '›',
    ndash: '–', mdash: '—', hellip: '…', bull: '•', trade: '™', euro: '€', larr: '←', rarr: '→', dagger: '†', permil: '‰',
    OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '\u200c', zwj: '\u200d',
  }),
]);

/** One pass, so `&amp;lt;` (an escaped `&lt;`) stays `&lt;` instead of becoming `<`. An unknown name is kept as written. */
export function decodeHtml(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z][a-z0-9]{1,10});/gi, (whole, entity: string) => {
    if (entity[0] !== '#') return NAMED.get(entity) ?? NAMED.get(entity.toLowerCase()) ?? whole;
    const code = /^#x/i.test(entity) ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
