import { describe, expect, it } from 'vitest';
import { isNewDevice } from '../../src/server/services/auth/new-device-alert.js';

describe('isNewDevice', () => {
  it('is false for the first sign-in ever (nothing to compare with)', () => {
    expect(isNewDevice([], 'Firefox')).toBe(false);
  });
  it('is false when the browser name was seen before', () => {
    expect(isNewDevice(['Chrome', 'Firefox'], 'Firefox')).toBe(false);
  });
  it('is true when earlier sign-ins exist and this browser name is new', () => {
    expect(isNewDevice(['Chrome'], 'Firefox')).toBe(true);
  });
  it('is false when the request has no browser name', () => {
    expect(isNewDevice(['Chrome'], undefined)).toBe(false);
  });
});
