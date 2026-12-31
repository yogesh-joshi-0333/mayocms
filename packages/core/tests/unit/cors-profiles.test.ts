import { describe, expect, it } from 'vitest';
import { corsDecision, parseCorsOrigins } from '../../src/server/http/cors-profiles.js';
import { EnvSchema } from '../../src/server/config/env.js';

// Task 144 (API-CORS-001): two CORS profiles. The admin profile (CORS_ORIGIN) is credentialed and may
// write; the public profile (CORS_PUBLIC_ORIGIN) is read-only and never credentialed. Both are exact
// origins only: no "*", no paths, no look-alikes.
describe('CORS origin parsing', () => {
  it('normalizes, de-duplicates and drops empties', () => {
    expect(parseCorsOrigins(' https://App.Example/ ,https://app.example, http://localhost:5173 ')).toEqual({
      origins: ['https://app.example', 'http://localhost:5173'],
      invalid: [],
    });
    expect(parseCorsOrigins('')).toEqual({ origins: [], invalid: [] });
  });

  it('reports wildcards, paths, credentials and non-http schemes as invalid', () => {
    const { origins, invalid } = parseCorsOrigins(
      '*,null,https://app.example/path,https://user:pass@app.example,ftp://app.example,app.example,https://app.example?x=1'
    );
    expect(origins).toEqual([]);
    expect(invalid).toHaveLength(7);
  });
});

describe('CORS profile decision', () => {
  const profiles = { admin: ['https://app.example'], public: ['https://reader.example'] };

  it('admin origins are credentialed for reads and writes', () => {
    expect(corsDecision(profiles, 'https://app.example', 'GET')).toEqual({ profile: 'admin', credentials: true });
    expect(corsDecision(profiles, 'https://app.example', 'POST')).toEqual({ profile: 'admin', credentials: true });
  });

  it('public origins are read-only and never credentialed', () => {
    expect(corsDecision(profiles, 'https://reader.example', 'GET')).toEqual({ profile: 'public', credentials: false });
    expect(corsDecision(profiles, 'https://reader.example', 'HEAD')).toEqual({ profile: 'public', credentials: false });
    expect(corsDecision(profiles, 'https://reader.example', 'POST')).toBeNull();
    expect(corsDecision(profiles, 'https://reader.example', 'DELETE')).toBeNull();
  });

  it('an origin in both profiles gets the admin profile; unlisted and look-alike origins get nothing', () => {
    const both = { admin: ['https://app.example'], public: ['https://app.example'] };
    expect(corsDecision(both, 'https://app.example', 'POST')).toEqual({ profile: 'admin', credentials: true });
    for (const origin of ['https://evil.example', 'http://app.example', 'https://app.example:8443', 'https://app.example.evil.test', 'null', undefined]) {
      expect(corsDecision(profiles, origin, 'GET'), String(origin)).toBeNull();
    }
  });
});

describe('CORS environment validation', () => {
  it('refuses a wildcard or malformed origin list at startup instead of ignoring it', () => {
    expect(EnvSchema.safeParse({ CORS_ORIGIN: '*' }).success).toBe(false);
    expect(EnvSchema.safeParse({ CORS_ORIGIN: 'https://app.example/path' }).success).toBe(false);
    expect(EnvSchema.safeParse({ CORS_PUBLIC_ORIGIN: '*' }).success).toBe(false);
    expect(EnvSchema.safeParse({ CORS_ORIGIN: 'https://app.example', CORS_PUBLIC_ORIGIN: 'https://reader.example' }).success).toBe(true);
    expect(EnvSchema.safeParse({}).success).toBe(true);
  });
});
