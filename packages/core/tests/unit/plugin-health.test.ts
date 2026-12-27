import { describe, it, expect } from 'vitest';
import { addHealthFailure, parseHealth, MAX_CRASH_HISTORY } from '../../src/server/services/plugins/plugin-health.js';

describe('plugin health record (survives a restart)', () => {
  it('counts a failure and keeps the time', () => {
    const next = addHealthFailure({}, 'booking', '2026-12-27T10:00:00.000Z', 'timed out');
    expect(next.booking.failures).toBe(1);
    expect(next.booking.lastFailureAt).toBe('2026-12-27T10:00:00.000Z');
    expect(next.booking.crashes).toEqual([{ at: '2026-12-27T10:00:00.000Z', message: 'timed out' }]);
  });

  it('does not change the old record and keeps other plugins', () => {
    const base = addHealthFailure({}, 'a', '2026-12-27T10:00:00.000Z', 'x');
    const next = addHealthFailure(base, 'b', '2026-12-27T11:00:00.000Z', 'y');
    expect(base.b).toBeUndefined();
    expect(next.a.failures).toBe(1);
    expect(next.b.failures).toBe(1);
  });

  it('keeps only the newest crashes and cuts long messages', () => {
    let h = {};
    for (let i = 0; i < MAX_CRASH_HISTORY + 5; i++) h = addHealthFailure(h, 'a', `2026-12-27T10:00:${String(i).padStart(2, '0')}.000Z`, 'm'.repeat(500));
    const a = (h as ReturnType<typeof parseHealth>).a;
    expect(a.failures).toBe(MAX_CRASH_HISTORY + 5);
    expect(a.crashes).toHaveLength(MAX_CRASH_HISTORY);
    expect(a.crashes[a.crashes.length - 1].at).toBe(`2026-12-27T10:00:${String(MAX_CRASH_HISTORY + 4).padStart(2, '0')}.000Z`);
    expect(a.crashes[0].message.length).toBeLessThanOrEqual(200);
  });

  it('reads stored text and ignores bad data', () => {
    expect(parseHealth(null)).toEqual({});
    expect(parseHealth('not json')).toEqual({});
    expect(parseHealth('[1,2]')).toEqual({});
    expect(parseHealth(JSON.stringify({ a: { failures: 'x' }, b: { failures: 2, lastFailureAt: null, crashes: [] } }))).toEqual({
      b: { failures: 2, lastFailureAt: null, crashes: [] },
    });
  });
});

describe('plugin diagnostics (#134)', () => {
  it('keeps the newest 50 log lines and counts host calls per method and per minute', async () => {
    const d = await import('../../src/server/services/plugins/plugin-diagnostics.js');
    d.resetPluginDiagnostics();
    for (let i = 0; i < 60; i++) d.recordPluginLog('chatty', i % 2 ? 'warn' : 'info', `line ${i}`, 1_000 + i);
    const out = d.getPluginDiagnostics('chatty');
    expect(out.logs).toHaveLength(50);
    expect(out.logs[0]!.message).toBe('line 10');
    expect(out.logs[49]!.message).toBe('line 59');

    const t0 = 5_000_000;
    d.recordPluginHostCall('busy', 'posts.list', false, t0 - 120_000);
    d.recordPluginHostCall('busy', 'posts.list', false, t0);
    d.recordPluginHostCall('busy', 'mail.send', true, t0 + 10);
    const s = d.getPluginDiagnostics('busy', t0 + 20).hostCalls;
    expect(s).toEqual({ total: 3, lastMinute: 2, refused: 1, byMethod: { 'posts.list': 2, 'mail.send': 1 } });
    expect(d.getPluginDiagnostics('unknown').hostCalls.total).toBe(0);
  });

  it('the engine warning of a plugin lands in its diagnostics', async () => {
    const d = await import('../../src/server/services/plugins/plugin-diagnostics.js');
    const { pluginEngine } = await import('../../src/server/services/plugins/plugin-engine.js');
    d.resetPluginDiagnostics();
    pluginEngine.setLogger({ warn: () => {}, error: () => {} });
    pluginEngine.warn({ plugin: 'noisy' }, 'something odd');
    expect(d.getPluginDiagnostics('noisy').logs.map((l) => l.message)).toEqual(['something odd']);
  });
});
