import { describe, it, expect } from 'vitest';
import {
  DEFAULT_MAX_ACTIVE_PLUGINS,
  activePluginLimitMessage,
  maxActivePlugins,
} from '../../src/server/services/plugins/plugin-limits.js';

describe('max active plugins guard (#134)', () => {
  it('defaults to 20 and reads MAYO_MAX_ACTIVE_PLUGINS', () => {
    expect(DEFAULT_MAX_ACTIVE_PLUGINS).toBe(20);
    expect(maxActivePlugins({})).toBe(20);
    expect(maxActivePlugins({ MAYO_MAX_ACTIVE_PLUGINS: '5' })).toBe(5);
  });

  it('ignores invalid values', () => {
    for (const bad of ['', 'abc', '0', '-3']) {
      expect(maxActivePlugins({ MAYO_MAX_ACTIVE_PLUGINS: bad })).toBe(20);
    }
  });

  it('allows activation below the limit and refuses at the limit with a clear message', () => {
    expect(activePluginLimitMessage(19, 20)).toBeNull();
    const msg = activePluginLimitMessage(20, 20);
    expect(msg).toContain('limit is 20');
    expect(msg).toContain('MAYO_MAX_ACTIVE_PLUGINS');
  });
});
