import { describe, expect, it } from 'vitest';
import { formatSetupBanner } from '../../src/server/services/installer/setup-token.js';

describe('first-start setup banner', () => {
  it('names the address and the code in plain words', () => {
    const text = formatSetupBanner('https://shop.example.com/', 4444, 'ABCD-EFGH-JKLM-NPQR');
    expect(text).toContain('Open   https://shop.example.com/setup');
    expect(text).toContain('ABCD-EFGH-JKLM-NPQR');
  });
  it('shows localhost instead of 0.0.0.0, which does not open on Windows', () => {
    expect(formatSetupBanner('http://0.0.0.0:4444', 4444, 'X')).toContain('http://localhost:4444/setup');
  });
});
