import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { passkeyErrorText } from '../../src/admin/passkey-error.js';

// The admin UI has no component-test setup; this guards the one line that matters.
describe('admin passkey login', () => {
  it('asks the authenticator for the user verification level the server chose', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/admin/views/LoginView.tsx'), 'utf8');
    expect(src).not.toMatch(/userVerification:\s*'(preferred|discouraged|required)'/);
    expect(src).toMatch(/userVerification:\s*optJson\.data\.userVerification/);
  });

  it('explains a cancelled or unknown passkey in plain words', () => {
    const raw = 'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#x';
    const text = passkeyErrorText(new DOMException(raw, 'NotAllowedError'), 'x');
    expect(text).not.toContain('w3.org');
    expect(text).toContain('use your password');
    expect(passkeyErrorText(new Error('Passkey login failed.'), 'x')).toBe('Passkey login failed.');
  });
});

describe('admin two-factor sign-in (U43)', () => {
  it('lets a recovery code (14 characters, letters and dashes) be typed', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/admin/views/LoginView.tsx'), 'utf8');
    const recovery = src.match(/useRecovery\s*\?\s*(\{[^}]*\})/)?.[1] ?? '';
    expect(Number(recovery.match(/maxLength: (\d+)/)?.[1])).toBeGreaterThanOrEqual('abcd-efgh-jkmn'.length);
    expect(recovery).not.toMatch(/pattern|numeric/);
    expect(src).toContain("t('login.useRecovery')");
    const i18n = readFileSync(resolve(process.cwd(), 'src/admin/i18n.ts'), 'utf8');
    expect(i18n).toContain('Use a recovery code');
  });
});
