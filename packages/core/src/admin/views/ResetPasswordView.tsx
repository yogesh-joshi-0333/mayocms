import { PasswordInput } from '../components/PasswordInput';
import { brandStyle, plainErrorMessage } from '../ui';
import { useRef, useState } from 'react';
import { BusyButton, runOnce } from '../components/BusyButton';
import { ArrowLeft, KeyRound } from 'lucide-react';
import type { SiteBrandingSettings } from '../types';

interface ResetPasswordViewProps {
  settings: SiteBrandingSettings;
}

/**
 * Two modes:
 * - no ?token → ask for email/username and send a reset link
 * - ?token=…  → choose a new password
 */
export function ResetPasswordView({ settings }: ResetPasswordViewProps) {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token') ?? '';
  const isInvite = params.get('invite') === '1';
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);
  /** One reset request at a time, whichever button or Enter key asks. */
  const submitting = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const accent = settings.adminColor || '#111113';

  const submit = async () => {
    setError(null);
    if (token && password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    try {
      const res = await fetch(token ? '/api/v1/auth/password-reset/confirm' : '/api/v1/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(token ? { token, newPassword: password } : { identifier }),
      });
      const json = (await res.json()) as { success: boolean; data?: { message?: string; user?: { id: string } }; error?: { message: string } };
      if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'Something went wrong. Please try again.');
      // An invited person is signed in with their first password.
      if (token && json.data?.user) {
        window.location.assign('/admin');
        return;
      }
      setDone(json.data?.message ?? 'Done.');
    } catch (err) {
      setError(plainErrorMessage(err, 'Something went wrong. Please try again.'));
    }
  };
  const submitOnce = () => runOnce(submitting, submit, setLoading);

  const inputClass =
    'w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';

  return (
    <main className="min-h-dvh flex items-center justify-center p-4">
      <div className="max-w-md w-full rounded-3xl glass-strong p-8 shadow-2xl">
        <div className="text-center mb-6">
          <div
            className="w-12 h-12 rounded-md flex items-center justify-center text-white mx-auto mb-3"
            style={brandStyle(accent)}
          >
            <KeyRound className="w-5 h-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-bold text-slate-100">{isInvite ? 'Welcome! Set your password' : token ? 'Choose a new password' : 'Reset your password'}</h1>
          <p className="text-xs text-slate-400 mt-1">
            {token
              ? 'At least 8 characters, with an uppercase letter, a lowercase letter and a number.'
              : "Enter your email or username and we'll email you a reset link."}
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-4 p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
            {error}
          </div>
        )}

        {done ? (
          <div role="status" className="p-3 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
            {done}
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void submitOnce(); }} className="space-y-4">
            {token ? (
              <>
                <div>
                  <label htmlFor="reset-password" className="block text-sm font-medium text-slate-200 mb-1.5">
                    {isInvite ? 'Password' : 'New password'}
                  </label>
                  <PasswordInput
                    id="reset-password"
                    autoComplete="new-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="reset-confirm" className="block text-sm font-medium text-slate-200 mb-1.5">
                    {isInvite ? 'Repeat password' : 'Repeat new password'}
                  </label>
                  <PasswordInput
                    id="reset-confirm"
                    autoComplete="new-password"
                    required
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </>
            ) : (
              <div>
                <label htmlFor="reset-identifier" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Email or username
                </label>
                <input
                  id="reset-identifier"
                  type="text"
                  autoComplete="username"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className={inputClass}
                />
              </div>
            )}
            <BusyButton
              type="submit"
              onClick={(e) => { if (e.currentTarget.form && !e.currentTarget.form.reportValidity()) { e.preventDefault(); return; } return submitOnce(); }}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white transition"
              style={brandStyle(accent)}
            >
              {loading ? 'Working…' : isInvite ? 'Set password and sign in' : token ? 'Change password' : 'Send reset link'}
            </BusyButton>
          </form>
        )}

        <a
          href="/admin/login"
          className="mt-5 inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" /> Back to sign in
        </a>
      </div>
    </main>
  );
}
