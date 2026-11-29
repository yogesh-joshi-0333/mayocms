import { afterEach, describe, expect, it } from 'vitest';
import { loadEnvConfig } from '../../src/server/config/env.js';
import { getSessionCookieName, getSessionTtlMs } from '../../src/server/services/auth/auth-service.js';

describe('Auth & Env Configuration Wiring (F-07)', () => {
  const prevCookieName = process.env.SESSION_COOKIE_NAME;
  const prevTtlDays = process.env.SESSION_TTL_DAYS;

  afterEach(() => {
    if (prevCookieName === undefined) delete process.env.SESSION_COOKIE_NAME;
    else process.env.SESSION_COOKIE_NAME = prevCookieName;

    if (prevTtlDays === undefined) delete process.env.SESSION_TTL_DAYS;
    else process.env.SESSION_TTL_DAYS = prevTtlDays;

    loadEnvConfig(true);
  });

  it('wires SESSION_COOKIE_NAME and SESSION_TTL_DAYS from validated env config', () => {
    process.env.SESSION_COOKIE_NAME = 'custom_mayo_sid';
    process.env.SESSION_TTL_DAYS = '14';
    loadEnvConfig(true);

    expect(getSessionCookieName()).toBe('custom_mayo_sid');
    expect(getSessionTtlMs()).toBe(14 * 24 * 60 * 60 * 1000);
  });
});
