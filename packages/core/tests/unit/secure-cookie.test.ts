import { afterEach, describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { secureCookie } from '../../src/server/config/secure-cookie.js';
import { loadEnvConfig } from '../../src/server/config/env.js';

const req = (secure: boolean) => ({ secure }) as unknown as Request;
const prev = { node: process.env.NODE_ENV, site: process.env.SITE_URL };

afterEach(() => {
  if (prev.node === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = prev.node;
  if (prev.site === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = prev.site;
  loadEnvConfig(true);
});

describe('session cookie Secure flag', () => {
  it('is set for HTTPS requests and https sites even without NODE_ENV=production', () => {
    process.env.NODE_ENV = 'development';
    process.env.SITE_URL = 'http://localhost:4444';
    loadEnvConfig(true);
    expect(secureCookie(req(false))).toBe(false);
    expect(secureCookie(req(true))).toBe(true);
    process.env.SITE_URL = 'https://example.com';
    loadEnvConfig(true);
    expect(secureCookie(req(false))).toBe(true);
  });

  it('is always set in production', () => {
    process.env.NODE_ENV = 'production';
    expect(secureCookie(req(false))).toBe(true);
  });
});
