import { describe, expect, it } from 'vitest';
import { parseSettingsHistoryKeep, SETTINGS_HISTORY_KEEP_CHOICES } from '../../src/server/services/system/settings-history-keep.js';
import { processMetricsSamples } from '../../src/server/services/system/metrics.js';

// Round 14 settings/ops11: settings-history retention setting + process metrics.
describe('core r14 settings/ops11 (unit)', () => {
  it('history keep: only listed choices honoured, corrupt falls back to 20', () => {
    expect(SETTINGS_HISTORY_KEEP_CHOICES).toEqual([5, 20, 50, 100]);
    expect(parseSettingsHistoryKeep('5')).toBe(5);
    expect(parseSettingsHistoryKeep(100)).toBe(100);
    expect(parseSettingsHistoryKeep(undefined)).toBe(20);
    expect(parseSettingsHistoryKeep(null)).toBe(20);
    expect(parseSettingsHistoryKeep('7')).toBe(20);
    expect(parseSettingsHistoryKeep('lots')).toBe(20);
    expect(parseSettingsHistoryKeep(0)).toBe(20);
    expect(parseSettingsHistoryKeep(-5)).toBe(20);
  });

  it('process metrics: cpu seconds, heap total and event-loop delay are sane numbers', () => {
    const s = processMetricsSamples();
    expect(s.cpuSecondsTotal).toBeGreaterThanOrEqual(0);
    expect(s.heapTotalBytes).toBeGreaterThan(0);
    expect(s.eventLoopDelayMeanSeconds).toBeGreaterThanOrEqual(0);
    expect(s.eventLoopDelayMaxSeconds).toBeGreaterThanOrEqual(s.eventLoopDelayMeanSeconds);
    for (const v of Object.values(s)) expect(Number.isFinite(v)).toBe(true);
  });
});
