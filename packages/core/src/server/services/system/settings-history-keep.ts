/**
 * @module services/system/settings-history-keep.ts
 * @description How many settings import/reset/revert history entries are kept.
 * Owner setting `settings_history_keep`; default 20, the old fixed limit, so
 * nothing changes until the owner picks another listed choice. A corrupt
 * stored value falls back to 20 and can never wipe the history.
 */

export const SETTINGS_HISTORY_KEEP_CHOICES = [5, 20, 50, 100] as const;
export const SETTINGS_HISTORY_KEEP_DEFAULT = 20;

export function parseSettingsHistoryKeep(value: string | number | undefined | null): number {
  const n = typeof value === 'number' ? value : Number(value);
  return (SETTINGS_HISTORY_KEEP_CHOICES as readonly number[]).includes(n) ? n : SETTINGS_HISTORY_KEEP_DEFAULT;
}
