/**
 * @module services/plugins/plugin-limits.ts
 * @description (stub) hourly limits per plugin.
 */
export const DRAFTS_PER_HOUR = 100;
export function takeHourlyToken(_kind: string, _plugin: string, _limit: number, _now = Date.now()): boolean {
  return true;
}
