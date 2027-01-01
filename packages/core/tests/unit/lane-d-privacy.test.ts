import { describe, expect, it } from 'vitest';
import { BROWSER_DATA_INVENTORY } from '../../src/server/services/privacy/personal-data.js';

// Lane D tasks 120/126/127: browser-data inventory completeness.
describe('browser-data inventory (120/126/127)', () => {
  it('names every cookie and storage key core sets', () => {
    const keys = BROWSER_DATA_INVENTORY.map((entry) => entry.key);
    for (const key of [
      'mayo_consent',
      'mayo_consent_categories',
      'mayo_session',
      'mayo_visitor',
      'mayo_pw_<postId>',
      'mayo.sidebar',
      'mayo.hiddenNotices',
      'mayo:saved-message',
      'mayo:draft:<postType>:<postId>',
      'mayo.betaNoticeDismissed',
      'mayo.adminView',
      'mayo-admin-language',
      'mayo.returnTo',
      'mayo:setup-draft',
      'mayo.dismissedUpdate.<version>',
      'mayo.dismissedUpdateResult.<status>.<version>',
    ]) {
      expect(keys, key).toContain(key);
    }
    expect(BROWSER_DATA_INVENTORY.every((entry) => entry.where.length > 0 && entry.purpose.length > 0)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

