import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InstallComplete } from '../../src/admin/setup/InstallComplete.js';

// Links and emails use the public address, so the last screen must say where to set it.
describe('setup wizard points to the site address setting', () => {
  it('the done screen shows the address used, the setting and the login link', () => {
    const html = renderToStaticMarkup(
      createElement(InstallComplete, { redirectUrl: '/admin/login', siteUrl: 'http://192.168.1.20:4321' }),
    );
    expect(html).toContain('<strong class="text-slate-100">http://192.168.1.20:4321</strong>');
    expect(html).toContain('Settings → Site address');
    expect(html).toContain('href="/admin/login"');
  });

  it('the wizard uses the done screen with the browser origin', () => {
    const wizard = readFileSync(join(__dirname, '..', '..', 'src', 'admin', 'setup', 'SetupWizard.tsx'), 'utf8');
    expect(wizard).toContain('<InstallComplete redirectUrl={installedRedirect} siteUrl={window.location.origin} />');
  });
});
