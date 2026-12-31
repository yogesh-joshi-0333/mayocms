import { describe, expect, it } from 'vitest';
import { maintenanceSummary } from '../../src/admin/components/MaintenanceCard.js';
import { EVENT_LABELS } from '../../src/admin/views/WebhooksView.js';
import { SUPPORTED_WEBHOOK_EVENTS } from '../../src/server/services/webhooks/webhook-service.js';

describe('maintenance card and webhook event names', () => {
  it('reads the state the server sends', () => {
    expect(maintenanceSummary({ active: false, manual: false })).toBe('It is off now.');
    expect(maintenanceSummary({ active: true, manual: true })).toBe('It is on now.');
    expect(maintenanceSummary({ active: true, manual: true, endsAt: Date.parse('2027-01-01T10:00:00Z') })).toContain('until');
    expect(maintenanceSummary({ active: true, manual: false })).toContain('planned window');
  });

  it('gives every event a plain name', () => {
    for (const event of SUPPORTED_WEBHOOK_EVENTS) expect(EVENT_LABELS[event], event).toBeTruthy();
  });
});
