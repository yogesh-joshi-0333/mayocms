import { describe, expect, it } from 'vitest';
import { digestSubject } from '../../src/server/services/notifications/notification-service.js';

describe('notification digest subject brand (task 170)', () => {
  it('uses the white-label brand, not Mayo', () => {
    expect(digestSubject('Acme Studio', 3)).toBe('Your Acme Studio digest (3 updates)');
    expect(digestSubject('Acme Studio', 1)).toBe('Your Acme Studio digest (1 update)');
  });

  it('falls back to Mayo only when no brand is set', () => {
    expect(digestSubject('', 2)).toBe('Your Mayo digest (2 updates)');
    expect(digestSubject('   ', 2)).toBe('Your Mayo digest (2 updates)');
  });
});
