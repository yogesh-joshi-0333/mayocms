import { expect, it } from 'vitest';
import { importRowText, signInSummary } from '../../src/admin/views/UsersView';

it('lists only the sign-in methods a person has', () => {
  expect(signInSummary({ twoFactorEnabled: false, passkeyCount: 0, appPasswordCount: 0, sessionCount: 1 })).toBe('Two-factor off · 1 session');
  expect(signInSummary({ twoFactorEnabled: true, passkeyCount: 1, appPasswordCount: 2 })).toBe('Two-factor on · 1 passkey · 2 app passwords');
});

it('says what happened to each imported line', () => {
  expect(importRowText({ status: 'would-create', username: 'mira' })).toBe('will be invited as @mira');
  expect(importRowText({ status: 'created', username: 'mira' })).toBe('invited as @mira');
  expect(importRowText({ status: 'created', username: 'mira', inviteLink: 'https://x' })).toContain('no email was sent');
  expect(importRowText({ status: 'error', message: "Role 'king' does not exist." })).toBe("not added: Role 'king' does not exist.");
});
