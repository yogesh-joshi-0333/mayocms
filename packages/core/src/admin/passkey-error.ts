/** Browsers report a cancelled, timed-out or unknown passkey with one technical sentence; say it in plain words. */
export function passkeyErrorText(err: unknown, fallback: string): string {
  const name = (err as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'The passkey was not used: it was cancelled, took too long, or this device has no passkey for this site. Try again, or use your password.';
  }
  if (name === 'InvalidStateError') return 'This device already has a passkey for this account.';
  if (name === 'SecurityError') return 'Passkeys do not work at this address. Open the site at its normal address (https).';
  return err instanceof Error && err.message ? err.message : fallback;
}
