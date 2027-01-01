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
import { getEnvConfig } from '../../config/env.js';
import { getSharedState } from '../shared/shared-state.js';
import { clearTotpFailures } from './totp-service.js';

export interface LockoutAccount {
  id: string;
  username: string;
  email: string;
}

/** Two-factor code tickets one account may get per window (each allows 5 code guesses). */
export const MAX_TOTP_TICKETS = 10;

const failureKeys = (account: Pick<LockoutAccount, 'username' | 'email'>) =>
  [...new Set([account.username, account.email].map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean))].map((v) => `acct:${v}`);

/** Ids of the accounts whose next sign-in would be refused: too many wrong passwords or two-factor codes. */
export async function pausedSignIns(accounts: LockoutAccount[]): Promise<Set<string>> {
  const state = getSharedState();
  const max = getEnvConfig().LOGIN_RATE_LIMIT_MAX;
  const [failures, tickets, codeLocks] = await Promise.all([
    state.counts('login', accounts.flatMap(failureKeys)),
    state.counts('totp-ticket', accounts.map((a) => `user:${a.id}`)),
    state.counts('totp-lock', accounts.map((a) => a.id)),
  ]);
  return new Set(
    accounts
      .filter((a) => (max > 0 && failureKeys(a).some((k) => (failures.get(k) ?? 0) >= max)) || (tickets.get(`user:${a.id}`) ?? 0) >= MAX_TOTP_TICKETS || codeLocks.has(a.id))
      .map((a) => a.id)
  );
}

/** Forgets password failures counted under the username and the email address. */
export async function clearLoginFailures(account: Pick<LockoutAccount, 'username' | 'email'>): Promise<void> {
  for (const key of failureKeys(account)) await getSharedState().take('login', key);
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
