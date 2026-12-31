/**
 * Security notice emails (audit F14): tell the account owner when a sign-in
 * credential changes, so a hijacked session cannot add a backdoor unnoticed.
 * Sent in the background; never blocks or fails the request.
 */
import { sendMail } from '../email/mailer.js';
import { getPublicSiteSettings } from '../content/public-content-service.js';

export type CredentialChange = 'password' | 'totp-enabled' | 'totp-disabled' | 'app-password' | 'passkey' | 'totp-wrong-code' | 'email' | 'new-device' | 'app-passwords-ended' | 'recovery-codes';

const WHAT: Record<CredentialChange, string> = {
  password: 'Your password was changed.',
  'totp-enabled': 'Two-factor authentication was turned on.',
  'totp-disabled': 'Two-factor authentication was turned off.',
  'app-password': 'A new application password was created.',
  passkey: 'A new passkey was added.',
  'totp-wrong-code': 'Someone entered your correct password but a wrong two-factor code.',
  'new-device': 'Someone signed in to your account from a browser we have not seen before.',
  'recovery-codes': 'New two-factor recovery codes were made. The old codes no longer work.',
  email: 'The email address of your account was changed. Notices and password links now go to the new address.',
  'app-passwords-ended': 'All application passwords of your account were ended. Anything using one must be set up again.',
};

/** Fire-and-forget: emails the user about a credential change on their account. */
export function notifyCredentialChange(
  user: { email: string; displayName: string },
  change: CredentialChange,
  detail?: string
): void {
  void (async () => {
    const settings = await getPublicSiteSettings().catch(() => null);
    const site = settings?.brandName || settings?.siteTitle || 'Mayo';
    await sendMail({
      to: user.email,
      subject: `Security notice for your ${site} account`,
      text: [
        `Hi ${user.displayName},`,
        '',
        WHAT[change] + (detail ? ` (${detail})` : ''),
        `When: ${new Date().toUTCString()}`,
        '',
        'If this was you, no action is needed.',
        change === 'email'
          ? 'If it was not you, contact the site administrator now.'
          : 'If it was not you, reset your password now and review your passkeys and application passwords.',
      ].join('\n'),
    });
  })().catch(() => undefined); // sendMail never throws; this only guards the settings lookup
}
