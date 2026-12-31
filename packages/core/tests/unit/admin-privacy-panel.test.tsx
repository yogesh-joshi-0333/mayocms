import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PrivacyPanel, PrivacyPanelView } from '../../src/admin/components/PrivacyPanel.js';

describe('admin privacy panel', () => {
  it('shows the AI crawler switch, retention days and the person field with labels', () => {
    const html = renderToStaticMarkup(createElement(PrivacyPanelView, {
      settings: { aiCrawlersAllowed: false, aiCrawlersBlocked: ['GPTBot'], formSubmissionRetentionDays: 30, commentIpRetentionDays: 90, commentSpamRetentionDays: 7, embedsClickToLoad: true },
      email: 'person@example.com',
      status: null,
    }));
    expect(html).toContain('Allow AI crawlers');
    expect(html).toContain('for="privacy-retention-days"');
    expect(html).toContain('value="30"');
    expect(html).toContain('for="privacy-email"');
    expect(html).toContain('person@example.com');
    expect(html).toContain('cannot be undone');
    expect(html).toContain('Block these AI crawlers one by one');
    expect(html).toContain('GPTBot');
    expect(html).toContain('for="privacy-comment-ip-days"');
    expect(html).toContain('for="privacy-comment-spam-days"');
  });

  it('offers erase only to a super-admin', () => {
    const manager = renderToStaticMarkup(createElement(PrivacyPanel, { isSuperAdmin: false }));
    expect(manager).toContain('Export this person');
    expect(manager).not.toContain('Erase this person');
    expect(manager).toContain('Only a super-admin can erase a person.');
    const owner = renderToStaticMarkup(createElement(PrivacyPanel, { isSuperAdmin: true }));
    expect(owner).toContain('Erase this person');
  });
});
