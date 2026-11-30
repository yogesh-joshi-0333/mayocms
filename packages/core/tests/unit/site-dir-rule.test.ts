import { describe, it, expect } from 'vitest';
import { join, resolve } from 'node:path';
import { PACKAGE_DIR, resolveSiteDir } from '../../src/server/config/paths.js';

describe('F7: site folder rule', () => {
  it('MAYO_SITE_DIR always wins', () => {
    expect(resolveSiteDir({ envSiteDir: '/srv/my-site', cwd: PACKAGE_DIR, packageDir: PACKAGE_DIR })).toBe(resolve('/srv/my-site'));
  });

  it('running from the framework package inside the repo uses <repo>/site, never the framework folder', () => {
    const site = resolveSiteDir({ cwd: PACKAGE_DIR, packageDir: PACKAGE_DIR });
    expect(site).toBe(join(resolve(PACKAGE_DIR, '..', '..'), 'site'));
    expect(site).not.toBe(PACKAGE_DIR);
  });

  it('an installed site runs from its own folder', () => {
    const siteFolder = resolve('/home/ana/my-site');
    const installedPackage = join(siteFolder, 'node_modules', 'mayocms');
    expect(resolveSiteDir({ cwd: siteFolder, packageDir: installedPackage })).toBe(siteFolder);
  });
});
