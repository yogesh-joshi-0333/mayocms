import { describe, it, expect } from 'vitest';
import { WIDGETS, widgetHtml, fillWidgets, type WidgetContext } from '../../src/server/services/content/design-layout.js';

// U92: the Theme Builder gets a "cart" widget, a plain link to the cart page.
const ctx = { post: { title: 'x' }, site: { title: 'Site' }, categories: [], tags: [], menu: [], recent: [] } as unknown as WidgetContext;

describe('cart widget', () => {
  it('is a known widget', () => {
    expect(WIDGETS).toContain('cart');
  });

  it('renders a link to /cart', () => {
    expect(widgetHtml('cart', ctx)).toBe('<a href="/cart">Cart</a>');
  });

  it('fills an empty widget element in a design', () => {
    const out = fillWidgets('<div class="m-cart" data-mayo-widget="cart"></div>', ctx);
    expect(out).toContain('<a href="/cart">Cart</a>');
  });
});
