import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatabaseDiagnosticsView, describeLatency } from '../../src/admin/components/DatabaseDiagnosticsCard.js';

const sample = {
  dialect: 'postgres' as const,
  version: '16.2',
  latencyMs: 4,
  ok: true,
  pool: { max: 10, connectTimeoutMs: 5000, statementTimeoutMs: 30000, ssl: 'verified' as const },
  slowQueryMs: 500,
  tables: [{ name: 'users', rows: 3 }, { name: 'posts', rows: null }],
};

describe('admin database diagnostics card', () => {
  it('words the answer time in plain terms', () => {
    expect(describeLatency(null, 500)).toBe('No answer');
    expect(describeLatency(4, 500)).toBe('4 ms');
    expect(describeLatency(900, 500)).toBe('900 ms (slow)');
  });

  it('shows engine, version, settings and counts', () => {
    const html = renderToStaticMarkup(createElement(DatabaseDiagnosticsView, { data: sample }));
    expect(html).toContain('postgres');
    expect(html).toContain('16.2');
    expect(html).toContain('4 ms');
    expect(html).toContain('users');
    expect(html).toContain('unknown');
  });

  it('says so when the database is down', () => {
    const html = renderToStaticMarkup(createElement(DatabaseDiagnosticsView, { data: { ...sample, ok: false, latencyMs: null } }));
    expect(html).toContain('does not answer');
  });
});
