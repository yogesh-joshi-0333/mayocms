import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { plainErrorMessage, plainStatusLabel } from '../../src/admin/ui.js';
import { LoadErrorState } from '../../src/admin/components/EmptyState.js';

describe('admin plain error and status words (Phase 0b)', () => {
  it('never shows a raw connection failure', () => {
    for (const err of [new TypeError('Failed to fetch'), new Error('NetworkError when attempting to fetch resource.'), new Error('Load failed')]) {
      expect(plainErrorMessage(err, 'Unable to load.')).toContain('could not be reached');
    }
    expect(plainErrorMessage(null, 'Unable to load.')).toBe('Unable to load.');
    expect(plainErrorMessage(new Error('Term is in use.'), 'Failed.')).toBe('Term is in use.');
  });

  it('reads stored statuses in plain words', () => {
    expect(plainStatusLabel('partially_refunded')).toBe('Partly refunded');
    expect(plainStatusLabel('paid')).toBe('Paid');
    expect(plainStatusLabel('past_due')).toBe('Payment overdue');
    expect(plainStatusLabel('canceled')).toBe('Cancelled');
    expect(plainStatusLabel('draft')).toBe('Draft');
  });

  it('a list that could not load says the content is safe and offers a retry, not "nothing yet"', () => {
    const html = renderToStaticMarkup(createElement(LoadErrorState, { what: 'forms', detail: 'Mayo could not be reached.', onRetry: () => {} }));
    expect(html).toContain('could not load your forms');
    expect(html).toContain('Nothing is deleted');
    expect(html).toContain('Try again');
    expect(html).not.toContain('No forms');
  });
});
