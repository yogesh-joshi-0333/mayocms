import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InstallComplete, siteUrlLine } from '../../src/admin/setup/InstallComplete.js';

// The wizard does not write .env, so its last screen must tell the owner the exact SITE_URL line to add.
describe('setup wizard shows the SITE_URL line', () => {
  it('turns the browser address into an origin-only .env line', () => {
    expect(siteUrlLine('http://localhost:4321')).toBe('SITE_URL=http://localhost:4321');
    expect(siteUrlLine('https://example.com/')).toBe('SITE_URL=https://example.com');
    expect(siteUrlLine('https://Example.com:8443/setup?x=1')).toBe('SITE_URL=https://example.com:8443');
  });

  it('the done screen shows the address used and the line, with the login link', () => {
    const html = renderToStaticMarkup(
      createElement(InstallComplete, { redirectUrl: '/admin/login', siteUrl: 'http://192.168.1.20:4321' }),
    );
    expect(html).toContain('SITE_URL=http://192.168.1.20:4321');
    expect(html).toContain('<strong class="text-slate-100">http://192.168.1.20:4321</strong>');
    expect(html).toContain('.env');
    expect(html).toContain('href="/admin/login"');
  });

  it('the wizard uses the done screen with the browser origin', () => {
    const wizard = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'setup', 'SetupWizard.tsx'), 'utf8');
    expect(wizard).toContain('<InstallComplete redirectUrl={installedRedirect} siteUrl={window.location.origin} />');
  });
});
