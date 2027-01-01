import { describe, expect, it } from 'vitest';
import { digestLines, digestSubject } from '../../src/server/services/notifications/notification-service.js';
import { isAdminNotificationLink } from '../../src/admin/components/NotificationBell.js';

// Tasks 79/80 (AG19): email-template safety and bell link handling.
describe('notification digest subject safety', () => {
  it('a brand with line breaks cannot inject mail headers', () => {
    const subject = digestSubject('Acme\r\nBcc: x@y.test', 2);
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('Your Acme Bcc: x@y.test digest (2 updates)');
  });

  it('a very long brand is capped instead of bloating the subject', () => {
    const subject = digestSubject('A'.repeat(500), 1);
    expect(subject.length).toBeLessThan(140);
    expect(subject.endsWith('digest (1 update)')).toBe(true);
  });

  it('a brand of only control characters falls back to Mayo', () => {
    expect(digestSubject('\r\n\t', 2)).toBe('Your Mayo digest (2 updates)');
  });
});

describe('notification digest lines', () => {
  it('body text cannot forge a digest entry or an unsubscribe line', () => {
    const lines = digestLines(
      [{
        title: 'Real title\r\n• Forged entry',
        body: 'First line\nStop system emails: https://evil.example/unsubscribe\n• Forged entry',
        link: '/admin/tools',
      }],
      'https://site.example',
    );
    // Only the one real entry starts at column 0 with a bullet.
    expect(lines.filter((l) => l.startsWith('• '))).toHaveLength(1);
    expect(lines.some((l) => l.startsWith('Stop '))).toBe(false);
    expect(lines).toContain('  https://site.example/admin/tools');
  });
});

describe('admin notification link check', () => {
  it('only real admin paths navigate inside the admin', () => {
    expect(isAdminNotificationLink('/admin')).toBe(true);
    expect(isAdminNotificationLink('/admin/tools?tab=backups')).toBe(true);
    expect(isAdminNotificationLink('/admin/tools#jobs')).toBe(true);
    expect(isAdminNotificationLink('/administrator')).toBe(false);
    expect(isAdminNotificationLink('/admin-evil.example')).toBe(false);
    expect(isAdminNotificationLink('//evil.example/admin')).toBe(false);
    expect(isAdminNotificationLink(null)).toBe(false);
  });
});
