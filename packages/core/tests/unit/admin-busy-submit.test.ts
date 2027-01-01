import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// V2 (2027-01-01 admin list): Login, Reset, Settings save and Widgets relied
// on an ad-hoc disabled flag. A double click / Enter-spam before the flag
// renders could send the request twice. They now use BusyButton (one request
// per action) and the submit handler itself is guarded with runOnce, so the
// form-submit path (Enter key) cannot slip past the button either.
const read = (path: string) => readFileSync(path, 'utf8');

describe('busy submit buttons', () => {
  it('login (password, 2FA and passkey) cannot be sent twice', () => {
    const src = read('src/admin/views/LoginView.tsx');
    expect(src).toContain("import { BusyButton, runOnce } from '../components/BusyButton';");
    expect(src).toContain('<BusyButton');
    expect(src).toContain('runOnce(submitting');
    // The click must not bypass the browser's required-field check.
    expect(src).toContain('reportValidity()');
    expect(src).not.toContain('disabled={loading}');
  });

  it('reset password cannot be sent twice', () => {
    const src = read('src/admin/views/ResetPasswordView.tsx');
    expect(src).toContain("import { BusyButton, runOnce } from '../components/BusyButton';");
    expect(src).toContain('<BusyButton');
    expect(src).toContain('runOnce(submitting');
    // The click must not bypass the browser's required-field check.
    expect(src).toContain('reportValidity()');
    expect(src).not.toContain('disabled={loading}');
  });

  it('settings save cannot be sent twice', () => {
    const src = read('src/admin/views/SettingsView.tsx');
    expect(src).toContain("import { BusyButton, runOnce } from '../components/BusyButton';");
    expect(src).toContain('<BusyButton');
    expect(src).toContain('runOnce(submitting');
    // The click must not bypass the browser's required-field check.
    expect(src).toContain('reportValidity()');
    expect(src).not.toContain('disabled={saving}');
  });

  it('widgets save cannot be sent twice', () => {
    const src = read('src/admin/views/WidgetsView.tsx');
    expect(src).toContain("import { BusyButton } from '../components/BusyButton';");
    expect(src).toContain('<BusyButton');
    expect(src).not.toContain('disabled={saving}');
  });
});
