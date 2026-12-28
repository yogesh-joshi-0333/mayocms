import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrokenLinksView } from '../../src/admin/components/BrokenLinksCard.js';

const report = {
  checkedAt: '2026-12-28T00:00:00.000Z', checked: 2, total: 5, truncated: true, nextOffset: 2,
  broken: [{ url: 'https://dead.example/x', status: 'broken' as const, httpStatus: 404, posts: [{ id: 'p1', title: 'One' }] }],
  internal: { count: 1, items: [{ postId: 'p1', title: 'One', slug: 'one', href: '/no-such-page' }], scannedPosts: 3, truncated: false },
};

describe('admin broken links view', () => {
  it('shows outside and inside broken links, the pages, and truncation', () => {
    const html = renderToStaticMarkup(createElement(BrokenLinksView, { report, onRun: () => {}, onReplace: () => {} }));
    expect(html).toContain('https://dead.example/x');
    expect(html).toContain('/no-such-page');
    expect(html).toContain('One');
    expect(html).toContain('2 of 5');
  });
  it('says when no check has run yet', () => {
    const html = renderToStaticMarkup(createElement(BrokenLinksView, { report: null, onRun: () => {}, onReplace: () => {} }));
    expect(html).toContain('No link check has run yet');
  });
});
