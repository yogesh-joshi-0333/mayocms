import { describe, expect, it } from 'vitest';
import { redactPayload } from '../../src/server/services/jobs/job-queue.js';

describe('job inspector payload redaction (task 161)', () => {
  it('redacts one-time-code style keys in camelCase too', () => {
    const out = redactPayload({
      otpCode: '123456',
      pinCode: '4321',
      verificationCode: '998877',
      resetCode: 'abc123',
      title: 'Hello',
    }) as Record<string, unknown>;
    expect(out.otpCode).toBe('[redacted]');
    expect(out.pinCode).toBe('[redacted]');
    expect(out.verificationCode).toBe('[redacted]');
    expect(out.resetCode).toBe('[redacted]');
    expect(out.title).toBe('Hello');
  });

  it('redacts provider key shapes hiding under innocent keys', () => {
    const out = redactPayload({
      note: 'key is sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
      ref: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      aws: 'AKIAIOSFODNN7EXAMPLE',
      plain: 'just a normal sentence about jobs',
    }) as Record<string, unknown>;
    expect(String(out.note)).not.toContain('sk-proj-');
    expect(String(out.ref)).not.toContain('ghp_');
    expect(String(out.aws)).not.toContain('AKIA');
    expect(out.plain).toBe('just a normal sentence about jobs');
  });
});
