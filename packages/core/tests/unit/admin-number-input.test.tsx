import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NumberInput, typedNumber } from '../../src/admin/components/NumberInput';

it('an emptied number box keeps the number it had, and never turns into 0', () => {
  expect(typedNumber('', 30)).toBe(30);
  expect(typedNumber('  ', 30)).toBe(30);
  expect(typedNumber('0', 30)).toBe(0);
  expect(typedNumber('12', 30)).toBe(12);
  expect(renderToStaticMarkup(<NumberInput id="n" min={1} value={5} onChange={() => undefined} />)).toContain('type="number" value="5"');
});
