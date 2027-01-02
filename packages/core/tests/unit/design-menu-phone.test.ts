import { describe, it, expect } from 'vitest';
import { fillWidgets, type WidgetContext } from '../../src/server/services/content/design-layout.js';

const ctx = {
  menu: [
    { label: 'About', href: '/about', children: [{ label: 'Team', href: '/team' }] },
    { label: 'Blog', href: '/post' },
  ],
} as unknown as WidgetContext;

describe('designed header menu on a phone', () => {
  it('has a Menu button holding the same links, beside the wide row', () => {
    const out = fillWidgets('<header class="m-header"><nav aria-label="Main" class="m-menu" data-mayo-widget="site-menu"></nav></header>', ctx);
    const wide = /<span class="mayo-menu-wide">([\s\S]*?)<\/span><details/.exec(out)?.[1];
    const phone = /<details class="mayo-menu-phone"><summary>Menu<\/summary>([\s\S]*?)<\/details><\/nav>/.exec(out)?.[1];
    expect(wide).toContain('<a href="/post">Blog</a>');
    expect(phone).toBe(wide);
  });

  it('shows only one copy: the button is hidden on wide screens, the row inside a header on phones', () => {
    const out = fillWidgets('<header><nav data-mayo-widget="site-menu"></nav></header>', ctx);
    expect(out).toContain('.mayo-menu-phone{display:none}');
    const media = /@media \(max-width:640px\)\{([^}]*\}[^}]*\})\}/.exec(out)?.[1] ?? '';
    expect(media).toContain(':is(header,.m-header) .mayo-menu-wide{display:none}');
    expect(media).toContain(':is(header,.m-header) .mayo-menu-phone{display:block');
  });

  it('an empty menu stays empty, with no lone button', () => {
    const out = fillWidgets('<nav data-mayo-widget="site-menu"></nav>', { ...ctx, menu: [] } as WidgetContext);
    expect(out).toBe('<nav data-mayo-widget="site-menu"></nav>');
  });
});
