import { describe, expect, it } from 'vitest';
import { getMayoVersion } from '../../src/server/config/version.js';
import { RELEASE_LINES, supportStatus } from '../../src/server/services/system/support-status.js';

// Task 197: an end-of-life version shows an admin banner. The dates live in
// one table in the code (updated by the release checklist), so the banner
// works offline and never depends on the update check reaching the network.
describe('support status (task 197)', () => {
  const lines = [
    { line: '0.1', securityUntil: '2027-04-01' },
    { line: '0.2', securityUntil: null },
  ];

  it('a line inside its security window is supported', () => {
    expect(supportStatus('0.1.3', new Date('2027-03-31T12:00:00Z'), lines)).toEqual({
      line: '0.1',
      eol: false,
      securityUntil: '2027-04-01',
    });
  });

  it('the day after the window ends the line is end of life', () => {
    expect(supportStatus('0.1.3', new Date('2027-04-02T00:00:00Z'), lines).eol).toBe(true);
  });

  it('the newest line (no end date yet) and unknown lines are not EOL', () => {
    expect(supportStatus('0.2.0', new Date('2030-01-01T00:00:00Z'), lines).eol).toBe(false);
    expect(supportStatus('9.9.9', new Date('2030-01-01T00:00:00Z'), lines)).toEqual({
      line: '9.9',
      eol: false,
      securityUntil: null,
    });
  });

  it('the version this code ships is not end of life', () => {
    expect(supportStatus(getMayoVersion()).eol).toBe(false);
    for (const entry of RELEASE_LINES) {
      expect(entry.line).toMatch(/^\d+\.\d+$/);
      if (entry.securityUntil !== null) expect(entry.securityUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});
