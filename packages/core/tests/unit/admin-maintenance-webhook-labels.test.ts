import { describe, expect, it } from 'vitest';
import { maintenanceSummary } from '../../src/admin/components/MaintenanceCard.js';
import { EVENT_LABELS, sendFailure } from '../../src/admin/views/WebhooksView.js';
import { SUPPORTED_WEBHOOK_EVENTS } from '../../src/server/services/webhooks/webhook-service.js';

describe('maintenance card and webhook event names', () => {
  it('reads the state the server sends', () => {
    expect(maintenanceSummary({ active: false, manual: false })).toBe('It is off now.');
    expect(maintenanceSummary({ active: true, manual: true })).toBe('It is on now.');
    expect(maintenanceSummary({ active: true, manual: true, endsAt: Date.parse('2027-01-01T10:00:00Z') })).toContain('until');
    expect(maintenanceSummary({ active: true, manual: false })).toContain('planned window');
  });

  it('says why a send failed without network codes', () => {
    expect(sendFailure('getaddrinfo ENOTFOUND hooks.example.com')).toContain('not found');
    expect(sendFailure('connect ECONNREFUSED 203.0.113.5:443')).toContain('not accepting connections');
    expect(sendFailure('Request timed out')).toContain('too long');
    expect(sendFailure('Webhook is turned off; delivery skipped.')).toBe('Webhook is turned off; delivery skipped.');
  });

  it('gives every event a plain name', () => {
    for (const event of SUPPORTED_WEBHOOK_EVENTS) expect(EVENT_LABELS[event], event).toBeTruthy();
  });
});
