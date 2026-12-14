/**
 * @module services/shared/secret-settings.ts
 * @description Site settings that are secrets: never exported, and never readable by plugins (options:read).
 */

export function isSecretSettingKey(key: string): boolean {
  return (
    key === 'preview_secret' ||
    /(^|_)(secret|token|password|api_?key|private_?key)(_|$)/i.test(key) ||
    key.startsWith('plugin_') ||
    key.startsWith('storage_') ||
    key.startsWith('theme_build') ||
    key.startsWith('active_theme_build')
  );
}
