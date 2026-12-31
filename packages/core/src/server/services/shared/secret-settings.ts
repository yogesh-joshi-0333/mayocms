/**
 * @module services/shared/secret-settings.ts
 * @description Site settings that are secrets or private working state: never exported, and never readable by plugins (options:read).
 */

export function isSecretSettingKey(rawKey: string): boolean {
  // Lower case first: MySQL compares setting keys without case, so PREVIEW_SECRET reads preview_secret.
  const key = rawKey.toLowerCase();
  return (
    key === 'preview_secret' ||
    key === 'import_progress' ||
    /(^|_)(secret|token|password|api_?key|private_?key)(_|$)/i.test(key) ||
    // Unpublished drafts and editors' notes (content-lifecycle.ts).
    /^post_(autosave|lock|scheduled_change|assignment|review):/.test(key) ||
    key.startsWith('plugin_') ||
    key.startsWith('storage_') ||
    key.startsWith('theme_build') ||
    key.startsWith('active_theme_build')
  );
}
