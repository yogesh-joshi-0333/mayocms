/**
 * Sign-in steps of the public /login page, kept apart from the DOM so they can be tested.
 * Step 1 sends the username and password. An account with two-factor login on answers
 * `mfaRequired` + a ticket (no session yet), so step 2 sends the ticket and the 6-digit code.
 */

export type LoginOutcome =
  | { kind: 'signed-in' }
  | { kind: 'code-needed'; ticket: string }
  | { kind: 'error'; message: string; restart: boolean };

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  json(): Promise<unknown>;
}>;

interface LoginReply {
  success?: boolean;
  data?: { mfaRequired?: boolean; mfaTicket?: string; user?: unknown };
  error?: { code?: string; message?: string };
}

/** One step: with no ticket the password step, with a ticket the code step. */
export async function loginStep(
  fetchFn: FetchLike,
  input: { email: string; password: string; ticket: string | null; code: string },
): Promise<LoginOutcome> {
  const codeStep = input.ticket !== null;
  let reply: LoginReply = {};
  let ok = false;
  try {
    const res = await fetchFn(codeStep ? '/api/v1/auth/login/totp' : '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        codeStep ? { mfaTicket: input.ticket, code: input.code.trim() } : { email: input.email, password: input.password },
      ),
    });
    ok = res.ok;
    reply = ((await res.json().catch(() => ({}))) ?? {}) as LoginReply;
  } catch {
    return { kind: 'error', message: 'Unable to sign in. Check your connection and try again.', restart: false };
  }

  if (!ok || !reply.success) {
    // An expired or used-up ticket means starting again from the password.
    const restart = codeStep && reply.error?.code === 'MFA_TICKET_INVALID';
    return { kind: 'error', message: reply.error?.message || 'Invalid credentials.', restart };
  }
  if (!codeStep && reply.data?.mfaRequired) {
    if (!reply.data.mfaTicket) return { kind: 'error', message: 'Unable to sign in.', restart: true };
    return { kind: 'code-needed', ticket: reply.data.mfaTicket };
  }
  return { kind: 'signed-in' };
}
