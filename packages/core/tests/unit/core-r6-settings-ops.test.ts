import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clearJobHandlers,
  hasJobHandler,
  isValidJobType,
  JobValidationError,
  listJobHandlerTypes,
  redactPayload,
  registerJobHandler,
} from '../../src/server/services/jobs/job-queue.js';
import { cronSecretOk, cronThrottled, noteBadCronTry, resetCronThrottle } from '../../src/server/services/jobs/cron-endpoint.js';
import { buildDiagnosticsBundle, scrubLine, scrubText } from '../../src/server/services/system/diagnostics.js';
import { getMaintenanceState, setMaintenance } from '../../src/server/services/system/maintenance.js';

describe('core r6 settings/ops (unit)', () => {
  it('job handler registry validates types and lists what can run', () => {
    clearJobHandlers();
    expect(isValidJobType('webhook:deliver')).toBe(true);
    expect(isValidJobType('bad type!')).toBe(false);
    expect(isValidJobType('')).toBe(false);
    expect(() => registerJobHandler('bad type!', () => {})).toThrow(JobValidationError);
    expect(() => registerJobHandler('ok:type', null as never)).toThrow(JobValidationError);
    registerJobHandler('zeta:run', () => {});
    registerJobHandler('alpha:run', () => {});
    expect(listJobHandlerTypes()).toEqual(['alpha:run', 'zeta:run']);
    expect(hasJobHandler('alpha:run')).toBe(true);
    expect(hasJobHandler('missing:run')).toBe(false);
    clearJobHandlers();
  });

  it('redacts session/otp keys and secret-looking string values, keeps plain data', () => {
    const out = redactPayload({
      sessionId: 'abc',
      csrfToken: 'abc',
      otp: '123456',
      shipping: 'express',
      note: 'Bearer abcdefghijklmnop',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart',
      callback: 'https://user:hunter2@example.com/hook',
      plain: 'https://example.com/hook',
      count: 3,
    }) as Record<string, unknown>;
    expect(out.sessionId).toBe('[redacted]');
    expect(out.csrfToken).toBe('[redacted]');
    expect(out.otp).toBe('[redacted]');
    expect(out.shipping).toBe('express');
    expect(out.note).toBe('[redacted]');
    expect(out.jwt).toBe('[redacted]');
    expect(out.callback).toBe('[redacted]');
    expect(out.plain).toBe('https://example.com/hook');
    expect(out.count).toBe(3);
  });

  it('cron secret check and throttle stay bounded under a flood of bad tries', () => {
    resetCronThrottle();
    expect(cronSecretOk('Bearer  correct-secret-1234', 'correct-secret-1234')).toBe(true);
    expect(cronSecretOk('Bearer wrong', 'correct-secret-1234')).toBe(false);
    expect(cronSecretOk(undefined, 'correct-secret-1234')).toBe(false);
    for (let i = 0; i < 5000; i += 1) noteBadCronTry(1_000_000 + i);
    expect(cronThrottled(1_004_999)).toBe(true);
    expect(cronThrottled(1_000_000 + 120_000)).toBe(false);
    resetCronThrottle();
  });

  it('diagnostics scrub covers cookies, JWTs, signed urls and private keys', () => {
    expect(scrubLine('Cookie: session=abc123; theme=dark')).not.toContain('abc123');
    expect(scrubLine('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signaturepart end')).not.toContain('eyJhbGci');
    expect(scrubLine('GET https://x.test/f?sig=abcdef123456&ok=1')).not.toContain('abcdef123456');
    expect(scrubLine('the password is hunter2 today')).not.toContain('hunter2');
    const bundle = buildDiagnosticsBundle({
      version: '0.1.0',
      checks: [{ name: 'key', status: 'warn', detail: '-----BEGIN PRIVATE KEY-----\nMIIBshortline\n-----END PRIVATE KEY-----' }],
      env: {},
    });
    expect(bundle).not.toContain('MIIBshortline');
    expect(scrubText('a\n-----BEGIN RSA PRIVATE KEY-----\nxyz\n-----END RSA PRIVATE KEY-----\nb')).toBe('a\n[redacted]\nb');
  });

  it('maintenance flag with corrupt field types does not crash and writes atomically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-maint-r6-'));
    try {
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'maintenance.json'), JSON.stringify({ enabled: true, message: 42, since: 'soon' }));
      const state = getMaintenanceState(dir);
      expect(state.active).toBe(true);
      expect(typeof state.message).toBe('string');
      expect(state.since).toBeUndefined();
      const on = setMaintenance(dir, true, 'Back soon');
      expect(on.manual).toBe(true);
      expect(getMaintenanceState(dir).message).toBe('Back soon');
      expect(setMaintenance(dir, false).manual).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
