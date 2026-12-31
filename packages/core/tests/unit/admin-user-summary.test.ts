import { expect, it } from 'vitest';
import { signInSummary } from '../../src/admin/views/UsersView';

it('lists only the sign-in methods a person has', () => {
  expect(signInSummary({ twoFactorEnabled: false, passkeyCount: 0, appPasswordCount: 0, sessionCount: 1 })).toBe('Two-factor off · 1 session');
  expect(signInSummary({ twoFactorEnabled: true, passkeyCount: 1, appPasswordCount: 2 })).toBe('Two-factor on · 1 passkey · 2 app passwords');
});
