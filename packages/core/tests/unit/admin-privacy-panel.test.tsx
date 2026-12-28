import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrivacyPanelView } from '../../src/admin/components/PrivacyPanel.js';

describe('admin privacy panel', () => {
  it('shows the AI crawler switch, retention days and the person field with labels', () => {
    const html = renderToStaticMarkup(createElement(PrivacyPanelView, {
      settings: { aiCrawlersAllowed: false, formSubmissionRetentionDays: 30 },
      email: 'person@example.com',
      status: null,
    }));
    expect(html).toContain('Allow AI crawlers');
    expect(html).toContain('for="privacy-retention-days"');
    expect(html).toContain('value="30"');
    expect(html).toContain('for="privacy-email"');
    expect(html).toContain('person@example.com');
    expect(html).toContain('cannot be undone');
  });
});
