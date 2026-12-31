/**
 * @module services/plugins/plugin-diagnostics.ts
 * @description In-memory diagnostics per plugin for the admin: the newest log lines (at most 50) and
 * host-call statistics (total, per method, last minute). Reset when the process restarts.
 */

export const MAX_DIAGNOSTIC_LOGS = 50;
const MAX_LINE = 300;
const MAX_METHODS = 100;

export interface PluginLogLine {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

interface Stats {
  logs: PluginLogLine[];
  calls: number;
  byMethod: Map<string, number>;
  refused: number;
  recent: number[];
}

const store = new Map<string, Stats>();

function statsFor(slug: string): Stats {
  let s = store.get(slug);
  if (!s) {
    s = { logs: [], calls: 0, byMethod: new Map(), refused: 0, recent: [] };
    store.set(slug, s);
  }
  return s;
}

export function recordPluginLog(slug: string, level: PluginLogLine['level'], message: string, now = Date.now()): void {
  const s = statsFor(slug);
  s.logs.push({ at: new Date(now).toISOString(), level, message: message.slice(0, MAX_LINE) });
  if (s.logs.length > MAX_DIAGNOSTIC_LOGS) s.logs.splice(0, s.logs.length - MAX_DIAGNOSTIC_LOGS);
}

/** Counts one host call; `refused` marks one stopped by the per-minute quota. */
export function recordPluginHostCall(slug: string, method: string, refused = false, now = Date.now()): void {
  const s = statsFor(slug);
  s.calls += 1;
  if (refused) s.refused += 1;
  if (s.byMethod.has(method) || s.byMethod.size < MAX_METHODS) s.byMethod.set(method, (s.byMethod.get(method) ?? 0) + 1);
  s.recent.push(now);
  const cutoff = now - 60_000;
  let i = 0;
  while (i < s.recent.length && s.recent[i]! < cutoff) i++;
  if (i > 0) s.recent.splice(0, i);
}

export function getPluginDiagnostics(slug: string, now = Date.now()) {
  const s = store.get(slug);
  if (!s) return { logs: [] as PluginLogLine[], logCounts: { info: 0, warn: 0, error: 0 }, hostCalls: { total: 0, lastMinute: 0, refused: 0, byMethod: {} as Record<string, number> } };
  const cutoff = now - 60_000;
  const logCounts = { info: 0, warn: 0, error: 0 };
  for (const line of s.logs) logCounts[line.level] += 1;
  return {
    logs: [...s.logs],
    logCounts,
    hostCalls: {
      total: s.calls,
      lastMinute: s.recent.filter((t) => t >= cutoff).length,
      refused: s.refused,
      byMethod: Object.fromEntries(s.byMethod),
    },
  };
}

export function resetPluginDiagnostics(slug?: string): void {
  if (slug) store.delete(slug);
  else store.clear();
}
