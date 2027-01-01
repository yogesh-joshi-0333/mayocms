import { describe, expect, it } from 'vitest';
import { supportStatus } from '../../src/server/services/system/support-status.js';

describe('support status version shapes (task 197)', () => {
  const lines = [{ line: '0.1', securityUntil: '2027-04-01' }];

  it('a v-prefixed version still finds its release line', () => {
    expect(supportStatus('v0.1.3', new Date('2027-04-02T00:00:00Z'), lines)).toEqual({
      line: '0.1',
      eol: true,
      securityUntil: '2027-04-01',
    });
  });

  it('a two-part version finds its release line', () => {
    expect(supportStatus('0.1', new Date('2027-04-02T00:00:00Z'), lines).eol).toBe(true);
  });

  it('a damaged end date never marks a line end of life', () => {
    const damaged = [{ line: '0.1', securityUntil: '2027-13-99' }];
    expect(supportStatus('0.1.3', new Date('2030-01-01T00:00:00Z'), damaged).eol).toBe(false);
  });
});
