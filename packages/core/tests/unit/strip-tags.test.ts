import { expect, it } from 'vitest';
import { cleanMetaDescription } from '../../src/shared/seo.js';
import { stripTags } from '../../src/shared/strip-tags.js';

it('a bold word or a link does not put a space before the comma; blocks still get one between them', () => {
  expect(stripTags('<p>Cut above a <b>bud</b>, <a href="/x">always</a>.</p><h2>Tools</h2><ul><li>Gloves</li><li>Shears</li></ul>'))
    .toBe('Cut above a bud, always. Tools Gloves Shears');
  expect(stripTags('one<br>two<br/>three <strong class="x">four</strong>!')).toBe('one two three four!');
  expect(stripTags('<article>a</article><section>b</section><summary>c</summary>')).toBe('a b c');
  expect(cleanMetaDescription('<p>Fresh <em>mint</em>; daily.</p>')).toBe('Fresh mint; daily.');
});
