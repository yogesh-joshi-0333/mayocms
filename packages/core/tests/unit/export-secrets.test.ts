import { describe, expect, it } from 'vitest';
import { isSecretSettingKey } from '../../src/server/routes/tools.js';

describe('site export never includes secrets', () => {
  it.each(['preview_secret', 'plugin_mayo-seo_google_verification', 'storage_x', 'smtp_password', 'stripe_api_key', 'webhook_token', 'theme_build_error:mac'])('%s is secret', (k) => {
    expect(isSecretSettingKey(k)).toBe(true);
  });
  it.each(['site_title', 'primary_color', 'active_theme', 'footer_text'])('%s is exported', (k) => {
    expect(isSecretSettingKey(k)).toBe(false);
  });
});
