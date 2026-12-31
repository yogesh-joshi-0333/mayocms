/** Tags that sit inside a line. Taking them out must not split "<b>bud</b>, always" into "bud , always". */
const INLINE_TAG = /<\/?(?:a|abbr|b|bdi|bdo|cite|code|del|dfn|em|font|i|ins|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|tt|u|var|wbr)(?:\s[^>]*)?\/?>/gi;

/** HTML as one line of text: inline tags vanish, any other tag becomes a space. Entities stay as they are. */
export function stripTags(html: string): string {
  return html.replace(INLINE_TAG, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
