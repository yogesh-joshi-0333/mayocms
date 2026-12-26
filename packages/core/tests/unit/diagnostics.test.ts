import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getSecurityChecks, scrubLine, buildDiagnosticsBundle } from '../../src/server/services/system/diagnostics.js';

describe('diagnostics', () => {
  it('flags a short secret key and a world-readable .env', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-diag-'));
    try {
      writeFileSync(join(dir, '.env'), 'X=1');
      chmodSync(join(dir, '.env'), 0o644);
      const checks = getSecurityChecks(dir, { MAYO_SECRET_KEY: 'short', NODE_ENV: 'production' }, 'linux');
      expect(checks.find((c) => c.name === 'secret key')?.status).toBe('fail');
      expect(checks.find((c) => c.name === 'permissions .env')?.status).toBe('warn');
      // Windows has no owner-only file mode: chmod changes nothing there, so the rest cannot be tested.
      if (process.platform === 'win32') return;
      chmodSync(join(dir, '.env'), 0o600);
      expect(getSecurityChecks(dir, { MAYO_SECRET_KEY: 'x'.repeat(40) }, 'linux').find((c) => c.name === 'permissions .env')?.status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scrubs secret patterns from every line', () => {
    const samples = ['MAYO_SECRET_KEY=abcd1234efgh5678', 'Authorization: Bearer abcdefghijklmnop', 'postgres://user:hunter2@db:5432/x', 'hash ' + 'a'.repeat(64), 'api_key: "sk-live-123"'];
    for (const s of samples) {
      const out = scrubLine(s);
      expect(out).not.toMatch(/hunter2|abcd1234efgh5678|abcdefghijklmnop|a{40}|sk-live-123/);
      expect(out).toContain('[redacted]');
    }
  });

  it('bundle lists setting names but never values', () => {
    const text = buildDiagnosticsBundle({ version: '1.0.0', checks: [{ name: 'x', status: 'ok', detail: 'fine token=supersecretvalue1' }], env: { MAYO_SECRET_KEY: 'topsecretvalue-topsecretvalue-1234', NODE_ENV: 'production' } });
    expect(text).toContain('MAYO_SECRET_KEY (secret)');
    expect(text).not.toContain('topsecretvalue');
    expect(text).not.toContain('supersecretvalue1');
  });
});
