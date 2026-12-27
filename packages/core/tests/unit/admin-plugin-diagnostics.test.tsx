import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginDiagnosticsView } from '../../src/admin/components/PluginDiagnosticsDialog.js';

const sample = {
  slug: 'demo',
  isActive: true,
  failureCount: 2,
  lastFailureAt: '2026-12-27T10:00:00.000Z',
  crashes: [],
  logs: [
    { at: '2026-12-27T10:00:01.000Z', level: 'info' as const, message: 'first line' },
    { at: '2026-12-27T10:00:02.000Z', level: 'error' as const, message: 'second line' },
  ],
  hostCalls: { total: 7, lastMinute: 3, refused: 1, byMethod: { 'posts.list': 5, 'options.get': 2 } },
};

describe('admin plugin diagnostics view', () => {
  it('shows failures, call statistics and methods', () => {
    const html = renderToStaticMarkup(createElement(PluginDiagnosticsView, { data: sample }));
    expect(html).toContain('2026-12-27T10:00:00.000Z');
    expect(html).toContain('posts.list');
    expect(html.indexOf('posts.list')).toBeLessThan(html.indexOf('options.get'));
  });

  it('lists the newest log line first', () => {
    const html = renderToStaticMarkup(createElement(PluginDiagnosticsView, { data: sample }));
    expect(html.indexOf('second line')).toBeLessThan(html.indexOf('first line'));
  });

  it('says so when there are no logs', () => {
    const html = renderToStaticMarkup(createElement(PluginDiagnosticsView, { data: { ...sample, logs: [], lastFailureAt: null } }));
    expect(html).toContain('No log lines yet');
    expect(html).toContain('None');
  });
});
