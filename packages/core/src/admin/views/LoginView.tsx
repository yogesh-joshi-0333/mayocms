import { brandStyle } from '../ui';
import { useState, type FormEvent } from 'react';
import { ArrowRight, Fingerprint, Loader2, Lock } from 'lucide-react';
import type { AdminUser, SiteBrandingSettings } from '../types';
import { passkeyErrorText } from '../passkey-error';

function toBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64: string): Uint8Array<ArrayBuffer> {
  const pad = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad);
  const bytes = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

interface LoginViewProps {
  settings: SiteBrandingSettings;
  onLoginSuccess: (user: AdminUser) => void;
}

export function LoginView({ settings, onLoginSuccess }: LoginViewProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the account has two-factor login on: the password was right, now ask for the code.
  const [mfaTicket, setMfaTicket] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch(mfaTicket ? '/api/v1/auth/login/totp' : '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mfaTicket ? { mfaTicket, code: totpCode.trim() } : { email, password }),
      });

      const json = (await res.json()) as {
        success: boolean;
        data?: { user?: AdminUser; mfaRequired?: boolean; mfaTicket?: string };
        error?: { code?: string; message: string };
      };

      if (!res.ok || !json.success || !json.data) {
        // An expired or burnt ticket means starting again from the password.
        if (json.error?.code === 'MFA_TICKET_INVALID') {
          setMfaTicket(null);
          setTotpCode('');
          setUseRecovery(false);
        }
        throw new Error(json.error?.message ?? 'Invalid credentials.');
      }

      if (json.data.mfaRequired && json.data.mfaTicket) {
        setMfaTicket(json.data.mfaTicket);
        return;
      }
      if (json.data.user) onLoginSuccess(json.data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="max-w-md w-full rounded-3xl glass-strong p-8 shadow-2xl">
        <div className="text-center mb-6">
          {settings.logoUrl ? (
            <img
              src={settings.logoUrl}
              alt={settings.brandName}
              className="w-12 h-12 rounded-md object-cover mx-auto mb-3 bg-slate-800"
            />
          ) : (
            <div
              className="w-12 h-12 rounded-md flex items-center justify-center text-white font-bold text-lg mx-auto mb-3"
              style={brandStyle(settings.adminColor)}
            >
              <Lock className="w-5 h-5" />
            </div>
          )}
          <h1 className="text-xl font-bold text-slate-100">{settings.brandName}</h1>
          <p className="text-xs text-slate-400 mt-1">Sign in to manage {settings.siteTitle}</p>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {mfaTicket ? (
            <div>
              <label htmlFor="login-totp" className="block text-sm font-medium text-slate-200 mb-1.5">
                {useRecovery ? 'Recovery code' : 'Authentication code'}
              </label>
              <input
                key={useRecovery ? 'recovery' : 'totp'}
                id="login-totp"
                {...(useRecovery
                  ? { autoComplete: 'off', autoCapitalize: 'none', spellCheck: false, maxLength: 20 }
                  : { inputMode: 'numeric' as const, autoComplete: 'one-time-code', pattern: '\\d{6}', maxLength: 6 })}
                required
                autoFocus
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder={useRecovery ? 'xxxx-xxxx-xxxx' : '123456'}
                className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm font-mono tracking-widest focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <p className="text-xs text-slate-400 mt-1.5">
                {useRecovery
                  ? 'Enter one of the recovery codes you saved when you turned on two-factor login. Each code works once.'
                  : 'Enter the 6-digit code from your authenticator app.'}
              </p>
              <button
                type="button"
                className="mt-1.5 text-xs text-slate-300 underline hover:text-slate-100"
                onClick={() => {
                  setUseRecovery(!useRecovery);
                  setTotpCode('');
                  setError(null);
                }}
              >
                {useRecovery ? 'Use the authenticator app instead' : 'No phone? Use a recovery code'}
              </button>
            </div>
          ) : (
          <>
          <div>
            <label htmlFor="login-email" className="block text-sm font-medium text-slate-200 mb-1.5">
              Email or Username
            </label>
            <input
              id="login-email"
              type="text"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              autoComplete="username"
              className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-sm font-medium text-slate-200 mb-1.5"
            >
              Password
            </label>
            <input
              id="login-password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              className="w-full px-3.5 py-2.5 rounded bg-slate-950 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          </>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50 transition"
            style={brandStyle(settings.adminColor)}
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> Signing in...
              </>
            ) : (
              <>
                Sign In <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          <div className="text-right">
            <a href="/admin/reset-password" className="text-xs text-slate-400 hover:text-slate-200">
              Forgot password?
            </a>
          </div>
        </form>

        <div className="mt-4 pt-4 border-t border-slate-800">
          <button
            type="button"
            disabled={loading}
            onClick={async () => {
              if (!window.PublicKeyCredential) {
                setError('WebAuthn passkeys are not supported in this browser.');
                return;
              }
              setError(null);
              setLoading(true);
              try {
                const optRes = await fetch('/api/v1/auth/passkeys/login/options', {
                  method: 'POST',
                });
                const optJson = (await optRes.json()) as {
                  success: boolean;
                  data?: {
                    challenge: string;
                    rpId: string;
                    timeout: number;
                    userVerification: UserVerificationRequirement;
                  };
                };
                if (!optRes.ok || !optJson.data) throw new Error('Failed to start passkey login.');

                const assertion = (await navigator.credentials.get({
                  publicKey: {
                    challenge: fromBase64Url(optJson.data.challenge),
                    rpId: optJson.data.rpId,
                    timeout: optJson.data.timeout,
                    userVerification: optJson.data.userVerification,
                  },
                })) as PublicKeyCredential | null;

                if (!assertion) throw new Error('Passkey sign-in was cancelled.');
                const resp = assertion.response as AuthenticatorAssertionResponse;
                const verifyRes = await fetch('/api/v1/auth/passkeys/login/verify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    credentialId: assertion.id,
                    clientDataJSON: toBase64Url(resp.clientDataJSON),
                    authenticatorData: toBase64Url(resp.authenticatorData),
                    signature: toBase64Url(resp.signature),
                  }),
                });
                const verifyJson = (await verifyRes.json()) as {
                  success: boolean;
                  data?: { user: AdminUser };
                  error?: { message: string };
                };
                if (!verifyRes.ok || !verifyJson.success || !verifyJson.data) {
                  throw new Error(verifyJson.error?.message ?? 'Passkey login failed.');
                }
                onLoginSuccess(verifyJson.data.user);
              } catch (err) {
                setError(passkeyErrorText(err, 'Passkey login failed.'));
              } finally {
                setLoading(false);
              }
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded text-sm font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 transition"
          >
            <Fingerprint className="w-4 h-4 text-emerald-400" />
            <span>Sign in with Passkey</span>
          </button>
        </div>
      </div>
    </div>
  );
}
