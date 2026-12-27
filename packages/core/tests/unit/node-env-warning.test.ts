import { describe, expect, it } from 'vitest';
import { nodeEnvWarning } from '../../src/server/config/env.js';

describe('nodeEnvWarning', () => {
  it('warns for a public SITE_URL without production mode', () => {
    expect(nodeEnvWarning('development', 'https://example.com')).toMatch(/NODE_ENV=production/);
    expect(nodeEnvWarning('test', 'http://blog.example.org:4444')).toMatch(/public address/);
  });
  it('stays quiet for production, local addresses and bad URLs', () => {
    expect(nodeEnvWarning('production', 'https://example.com')).toBeNull();
    expect(nodeEnvWarning('development', 'http://localhost:4444')).toBeNull();
    expect(nodeEnvWarning('development', 'http://127.0.0.1:4444')).toBeNull();
    expect(nodeEnvWarning('development', 'http://mysite.local')).toBeNull();
    expect(nodeEnvWarning('development', 'not a url')).toBeNull();
  });
});
