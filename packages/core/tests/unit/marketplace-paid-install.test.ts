import { describe, expect, it } from 'vitest';
import { installBlockedReason } from '../../src/admin/marketplace-status';

describe('paid items in the Marketplace say why Install is off (QA U22)', () => {
  it('asks for a key when none is saved or typed', () => {
    expect(installBlockedReason(true, false, '')).toContain('licence key');
    expect(installBlockedReason(true, false, '   ')).toContain('licence key');
  });
  it('says nothing for free items, saved keys or a typed key', () => {
    expect(installBlockedReason(false, false, '')).toBe('');
    expect(installBlockedReason(true, true, '')).toBe('');
    expect(installBlockedReason(true, false, 'MAYO-AAAAA')).toBe('');
  });
});
