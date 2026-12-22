import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installStatusText } from '../../src/admin/marketplace-status.js';

const view = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'views', 'MarketplaceView.tsx'), 'utf8');

describe('Marketplace screen explains a release that needs a newer Mayo', () => {
  it('shows the incompatible reason instead of a plain installed line', () => {
    const text = installStatusText({
      installedVersion: '1.0.0',
      latestVersion: '2.0.0',
      updateAvailable: false,
      incompatible: 'SEO Pro needs Mayo >=2.0.0; this site runs 1.4.0.',
    });
    expect(text).toBe('Installed 1.0.0. Version 2.0.0 needs a newer Mayo: SEO Pro needs Mayo >=2.0.0; this site runs 1.4.0.');
  });

  it('keeps the existing wording otherwise', () => {
    expect(installStatusText(undefined)).toBe('Not installed');
    expect(installStatusText({ installedVersion: '1.0.0', latestVersion: '1.1.0', updateAvailable: true })).toBe('Installed 1.0.0, update available');
    expect(installStatusText({ installedVersion: '1.1.0', latestVersion: '1.1.0', updateAvailable: false })).toBe('Installed 1.1.0');
  });

  it('the view uses the helper and keeps the incompatible field from the API', () => {
    expect(view).toContain('installStatusText(upd)');
    expect(view).toMatch(/incompatible\?: string;/);
  });
});
