/**
 * `options:read:<key>` must never cover a secret setting: `preview_secret` signs draft-preview links, and
 * `plugin_*` / `storage_*` hold other plugins' settings and data (API keys included).
 */
import { describe, expect, it } from 'vitest';
import { isValidPluginPermission } from '../../src/server/services/plugins/plugin-permissions.js';

describe('options:read permissions', () => {
  it('refuse secret settings and other plugins’ data', () => {
    for (const key of ['preview_secret', 'smtp_password', 'ai_api_key', 'payments_stripe_secret_key', 'plugin_other_apiKey', 'storage_other_cart', 'active_theme_build', 'PREVIEW_SECRET', 'Plugin_other_apiKey', 'STORAGE_other_cart']) {
      expect(isValidPluginPermission(`options:read:${key}`), key).toBe(false);
    }
  });

  it('allow public site options', () => {
    for (const key of ['site_title', 'site_tagline', 'primary_color']) {
      expect(isValidPluginPermission(`options:read:${key}`), key).toBe(true);
    }
  });
});
