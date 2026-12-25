import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MayoDB } from '../../src/server/db/client.js';
import { installOrUpdateFromMarketplace } from '../../src/server/services/marketplace/marketplace-service.js';
import { extractPackageZip } from '../../src/server/services/shared/zip-utils.js';
import { ensureSecretKey } from '../../src/server/routes/setup.js';
import { duplicateTheme } from '../../src/server/services/themes/theme-duplicate.js';

/** Found on Vercel: a theme was "installed" and then missing, because each function has its own temporary disk. */
describe('a host that keeps no added files (MAYO_PACKAGES_READONLY=1)', () => {
  beforeEach(() => void vi.stubEnv('MAYO_PACKAGES_READONLY', '1'));
  afterEach(() => void vi.unstubAllEnvs());
  const db = {} as MayoDB;

  it.each(['theme.json', 'plugin.json'])('refuses a ZIP with %s before writing anything', (manifest) => {
    const zip = new AdmZip();
    zip.addFile(`x/${manifest}`, Buffer.from('{}'));
    const target = vi.fn(() => 'unused');
    expect(() => extractPackageZip(zip.toBuffer(), manifest, target)).toThrow(expect.objectContaining({ code: 'PACKAGES_READONLY', httpStatus: 409 }));
    expect(target).not.toHaveBeenCalled();
  });

  it.each(['theme', 'plugin'] as const)('refuses a marketplace %s without downloading it', async (kind) => {
    const fetchFn = vi.fn();
    await expect(installOrUpdateFromMarketplace(db, 'landing', kind, 'unused', { fetchFn })).rejects.toMatchObject({ code: 'PACKAGES_READONLY', httpStatus: 409 });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('makes no encryption key that would be lost with the disk (two-factor users would be locked out)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mayo-key-'));
    try {
      vi.stubEnv('MAYO_SECRET_KEY', '');
      ensureSecretKey(dir);
      expect(process.env.MAYO_SECRET_KEY).toBe('');
      expect(existsSync(join(dir, '.env'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to duplicate a theme', async () => {
    await expect(duplicateTheme(db, 'default', 'my-copy', 'My copy', 'unused')).rejects.toMatchObject({ code: 'PACKAGES_READONLY' });
  });
});
