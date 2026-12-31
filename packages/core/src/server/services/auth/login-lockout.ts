/**
 * @module services/auth/login-lockout.ts
 * @description Clearing sign-in throttling for one account, in one place.
 *
 * The login route counts failures under both the typed username and the
 * email address, and two-factor sign-in has its own failure pause and
 * ticket budget. Every path that clears a lockout (a successful sign-in,
 * an administrator unlocking the account, the server command line) must
 * clear the same keys, or the account stays locked through the other door.
 */
import { getSharedState } from '../shared/shared-state.js';
import { clearTotpFailures } from './totp-service.js';

export interface LockoutAccount {
  id: string;
  username: string;
  email: string;
}

/** Forgets password failures counted under the username and the email address. */
export async function clearLoginFailures(account: Pick<LockoutAccount, 'username' | 'email'>): Promise<void> {
  for (const identifier of new Set([account.username, account.email])) {
    const normalized = String(identifier ?? '').trim().toLowerCase();
    if (normalized) await getSharedState().take('login', `acct:${normalized}`);
  }
}

/**
 * Full unlock: password failures, the two-factor failure pause and the
 * two-factor ticket budget. The per-address budget is deliberately kept:
 * it protects every account from one address, and signing in does not
 * give it back either.
 */
export async function clearLoginLockout(account: LockoutAccount): Promise<void> {
  await clearLoginFailures(account);
  await getSharedState().take('totp-ticket', `user:${account.id}`);
  await clearTotpFailures(account.id);
}
