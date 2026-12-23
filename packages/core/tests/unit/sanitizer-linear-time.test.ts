/**
 * The HTML readers must take linear time. A tag pattern that scans to the end of the input from every "<"
 * (an unclosed tag, quote, comment or script) took seconds on 80 KB, and one request blocks the whole
 * server while it runs. Bodies may be 2 MB, so even a mildly quadratic pattern is a denial of service.
 */
import { describe, it, expect } from 'vitest';
import { sanitizePluginHtml, stripAllTags } from '../../src/server/services/content/html-sanitizer.js';
import { sanitizeDesignHtml, sanitizeDesignCss } from '../../src/server/services/content/design-sanitizer.js';
import { fromEditableHtml } from '../../src/server/services/content/wp-content.js';
import { parseGutenbergToTipTap, parseInlineHtml, parseTableHtml } from '../../src/server/services/importer/gutenberg-parser.js';

const SIZE = 200_000;
const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length));

const PAYLOADS: Record<string, string> = {
  'unclosed tags': fill('<a'),
  'unclosed tags with attributes': fill('<p x'),
  'unclosed quotes': fill('<a title="'),
  'unclosed single quotes': fill("<a title='"),
  'quote opened once': '<a "' + fill('<b '),
  'unclosed scripts': fill('<script>'),
  'unclosed styles': fill('<style>'),
  'unclosed iframes': fill('<iframe>'),
  'unclosed comments': fill('<!--'),
  'unclosed paragraphs': fill('<p>'),
  'unclosed list items': fill('<li>'),
  'unclosed table rows': fill('<tr><td>'),
  'unclosed block comments': fill('<!-- wp:paragraph '),
  'unclosed block attributes': fill('<!-- wp:paragraph {'),
  'unclosed nested blocks': fill('<!-- wp:group --><ul><li>a'),
  'closers without openers': fill('<!-- /wp:group --></li></ul>'),
  'unclosed css comments': fill('/*'),
  'unclosed css urls': '.a{background:' + fill('url(') + '}',
  'keyframes without braces': '@keyframes k{' + fill('0% '),
};

const READERS: Record<string, (input: string) => unknown> = {
  sanitizePluginHtml,
  stripAllTags,
  sanitizeDesignHtml,
  sanitizeDesignCss: (s) => sanitizeDesignCss(s, 'x'),
  fromEditableHtml: (s) => fromEditableHtml(s),
  parseGutenbergToTipTap,
  parseInlineHtml,
  parseTableHtml,
};

// A linear pass over 200 KB takes milliseconds; the quadratic patterns took 2 to 60 seconds.
const BUDGET_MS = 1500;

describe('HTML readers run in linear time on hostile input', () => {
  for (const [reader, read] of Object.entries(READERS)) {
    it(`${reader} stays under ${BUDGET_MS} ms on every payload`, () => {
      const slow: string[] = [];
      for (const [name, input] of Object.entries(PAYLOADS)) {
        const start = performance.now();
        read(input);
        const ms = performance.now() - start;
        if (ms > BUDGET_MS) slow.push(`${name}: ${Math.round(ms)} ms`);
      }
      expect(slow).toEqual([]);
    }, 600_000);
  }
});
