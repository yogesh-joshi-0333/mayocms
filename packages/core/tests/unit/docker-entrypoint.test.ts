import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// HO10: the ready-made Docker image makes its encryption key on the first start and keeps it in the volume.
// @ts-expect-error plain .mjs deploy script, no types
import { ensureDockerSecretKey } from '../../../../deploy/docker-entrypoint.mjs';

describe('docker entrypoint secret key', () => {
  it('makes a 32+ character key once, in a private .env, and keeps it on the next start', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-docker-'));
    try {
      expect(ensureDockerSecretKey(dir, {})).toBe(true);
      const first = readFileSync(join(dir, '.env'), 'utf8');
      expect(first).toMatch(/^MAYO_SECRET_KEY=[A-Za-z0-9_-]{32,}$/m);
      if (process.platform !== 'win32') expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
      expect(ensureDockerSecretKey(dir, {})).toBe(false);
      expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never replaces a key from the environment or an existing .env line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-docker-'));
    try {
      expect(ensureDockerSecretKey(dir, { MAYO_SECRET_KEY: 'x'.repeat(40) })).toBe(false);
      writeFileSync(join(dir, '.env'), `SITE_URL=https://example.com\nMAYO_SECRET_KEY=${'y'.repeat(40)}\n`);
      expect(ensureDockerSecretKey(dir, {})).toBe(false);
      expect(readFileSync(join(dir, '.env'), 'utf8')).toContain('y'.repeat(40));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
