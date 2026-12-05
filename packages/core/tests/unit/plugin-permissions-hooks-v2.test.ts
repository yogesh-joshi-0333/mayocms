import { describe, expect, it } from 'vitest';
import { describePermissionPlainEnglish, isValidPluginPermission } from '../../src/server/services/plugins/plugin-permissions.js';

describe('hook permissions (Hooks v2)', () => {
  it('accepts core hooks and other plugins\' hooks, refuses wildcards and odd names', () => {
    expect(isValidPluginPermission('hooks:save_post')).toBe(true);
    expect(isValidPluginPermission('hooks:mayo-shop/order_paid')).toBe(true);
    expect(isValidPluginPermission('hooks:mayo-shop/cart.totals')).toBe(true);
    for (const bad of ['hooks:*', 'hooks:mayo-shop/*', 'hooks:/x', 'hooks:a/b/c', 'hooks:Shop/x', 'hooks:mayo-shop/', 'hooks:../x']) {
      expect(isValidPluginPermission(bad), bad).toBe(false);
    }
  });

  it('describes another plugin\'s hook in plain words', () => {
    expect(describePermissionPlainEnglish('hooks:mayo-shop/order_paid')).toBe('Listen to the "order_paid" hook of the plugin "mayo-shop"');
  });
});
