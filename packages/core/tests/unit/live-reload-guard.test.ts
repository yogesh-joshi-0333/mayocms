import { describe, expect, it } from 'vitest';
import { isLoopbackAddress, MAX_LIVE_CLIENTS } from '../../src/server/services/themes/live-reload.js';

describe('live reload endpoint guard', () => {
  it('accepts only loopback addresses', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(a)).toBe(true);
    for (const a of ['10.0.0.5', '192.168.1.2', '203.0.113.9', '::ffff:10.0.0.1', '', undefined]) {
      expect(isLoopbackAddress(a)).toBe(false);
    }
  });
  it('caps the number of clients', () => {
    expect(MAX_LIVE_CLIENTS).toBeGreaterThan(0);
    expect(MAX_LIVE_CLIENTS).toBeLessThanOrEqual(50);
  });
});
