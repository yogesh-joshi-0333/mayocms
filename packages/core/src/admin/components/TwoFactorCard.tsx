import { useEffect, useState, type FormEvent } from 'react';
import { Loader2, ShieldCheck, Smartphone } from 'lucide-react';
import { encode } from 'uqr';
import { promptDialog } from './Dialog';
import { plainErrorMessage } from '../ui';

type Mode = 'loading' | 'off' | 'setup' | 'on';

/** Drawn in the browser: the secret in it never leaves the page. */
export function QrCode({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 4 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="w-48 h-48 rounded" role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges">
      <path fill="#fff" d={`M0 0h${size}v${size}H0z`} />
      <path fill="#000" d={path} />
    </svg>
  );
}

/** Turn two-factor login (authenticator app codes) on or off for the signed-in user. */
export function TwoFactorCard({ onChanged }: { onChanged?: () => void }) {
  const [mode, setMode] = useState<Mode>('loading');
  const [secret, setSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [appPasswords, setAppPasswords] = useState(0);
  const [endAppPasswords, setEndAppPasswords] = useState(false);
  const [appPasswordWarning, setAppPasswordWarning] = useState<string | null>(null);
  const [setupExpiresAt, setSetupExpiresAt] = useState<string | null>(null);

  useEffect(() => {
    void fetch('/api/v1/auth/totp')
      .then((r) => r.json() as Promise<{ data?: { enabled: boolean; recoveryCodesRemaining?: number; applicationPasswords?: number } }>)
      .then((j) => {
        setMode(j.data?.enabled ? 'on' : 'off');
        setRemaining(j.data?.recoveryCodesRemaining ?? null);
        setAppPasswords(j.data?.applicationPasswords ?? 0);
      })
      .catch(() => {
        setMode('off');
        setError('Could not check whether two-factor login is on. Reload the page to try again.');
      });
  }, []);

  const call = async (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { data?: Record<string, unknown>; error?: { message: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Something went wrong.');
      return json.data ?? {};
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    try {
      const password = await promptDialog({ title: 'Confirm your password', message: 'Turning on two-factor sign-in needs your current password.', label: 'Current password', secret: true, confirmText: 'Continue' });
      if (!password) return;
      const data = await call('/api/v1/auth/totp/setup', { password });
      setSecret(String(data.secret ?? ''));
      setOtpauthUrl(String(data.otpauthUrl ?? ''));
      setSetupExpiresAt(typeof data.expiresAt === 'string' ? data.expiresAt : null);
      setMode('setup');
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not start setup.'));
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const data = await call('/api/v1/auth/totp/enable', { code: code.trim(), endApplicationPasswords: endAppPasswords });
      setAppPasswordWarning(typeof data.applicationPasswordWarning === 'string' ? data.applicationPasswordWarning : null);
      setAppPasswords(typeof data.applicationPasswordsRemaining === 'number' ? data.applicationPasswordsRemaining : 0);
      setCodes((data.recoveryCodes as string[] | undefined) ?? []);
      setRemaining(((data.recoveryCodes as string[] | undefined) ?? []).length);
      setCode('');
      setSecret('');
      setMode('on');
      onChanged?.();
    } catch (err) {
      const message = plainErrorMessage(err, 'That code is not valid.');
      setError(message);
      if (message.includes('expired')) {
        setSecret('');
        setOtpauthUrl('');
        setMode('off');
      }
    }
  };

  const regenerate = async () => {
    try {
      const pw = await promptDialog({ title: 'Confirm your password', message: 'New recovery codes replace the old ones.', label: 'Current password', secret: true, confirmText: 'Generate' });
      if (!pw) return;
      const data = await call('/api/v1/auth/totp/recovery-codes', { password: pw });
      const list = (data.recoveryCodes as string[] | undefined) ?? [];
      setCodes(list);
      setRemaining(list.length);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not create new codes.'));
    }
  };

  const turnOff = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await call('/api/v1/auth/totp/disable', { password });
      setPassword('');
      setMode('off');
      onChanged?.();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not turn it off.'));
    }
  };

  const input =
    'px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
  const button =
    'inline-flex items-center gap-2 px-4 py-2 rounded text-sm font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50';

  return (
    <section className="rounded-3xl glass p-5 space-y-3" aria-labelledby="twofa-title">
      <h2 id="twofa-title" className="text-base font-bold text-slate-100 flex items-center gap-2">
        <Smartphone className="w-4 h-4 text-blue-400" aria-hidden="true" /> Two-factor login
      </h2>
      <p className="text-xs text-slate-400">
        Ask for a 6-digit code from an authenticator app (Google Authenticator, 1Password, Authy…) after your password.
      </p>

      {error && (
        <p role="alert" className="text-xs text-red-300">
          {error}
        </p>
      )}

      {mode === 'loading' && <Loader2 className="w-4 h-4 animate-spin text-slate-400" aria-label="Loading" />}

      {mode === 'off' && (
        <button type="button" className={button} disabled={busy} onClick={() => void start()}>
          Turn on two-factor login
        </button>
      )}

      {mode === 'setup' && (
        <form onSubmit={(e) => void confirm(e)} className="space-y-3">
          <ol className="text-xs text-slate-300 list-decimal ml-4 space-y-1">
            <li>In your authenticator app, add an account and scan this code.</li>
            <li>
              Cannot scan it? Choose "enter a setup key" and type <code className="font-mono text-emerald-300 break-all select-all">{secret}</code>{' '}
              (time-based). Or open <a className="underline" href={otpauthUrl}>this link</a> on your phone.
            </li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          <p className="text-xs text-slate-400">
            Finish within 30 minutes{setupExpiresAt ? ` (by ${new Date(setupExpiresAt).toLocaleTimeString()})` : ''} — after that this setup
            expires and you start again, so an abandoned setup key cannot be used later.
          </p>
          <QrCode text={otpauthUrl} />
          {appPasswords > 0 && (
            <div className="rounded border border-amber-500/40 p-3 space-y-2">
              <p className="text-xs text-amber-200">
                {appPasswords} application password{appPasswords === 1 ? '' : 's'} can sign in without a two-factor code.
                They keep working unless you end them here.
              </p>
              <label className="flex items-center gap-2 text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={endAppPasswords}
                  onChange={(e) => setEndAppPasswords(e.target.checked)}
                />
                End all application passwords when two-factor turns on
              </label>
            </div>
          )}
          <label htmlFor="twofa-code" className="block text-xs text-slate-300">
            6-digit code
          </label>
          <div className="flex gap-2">
            <input
              id="twofa-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`${input} w-32 font-mono`}
            />
            <button type="submit" className={button} disabled={busy}>
              Confirm
            </button>
          </div>
        </form>
      )}

      {mode === 'on' && (
        <form onSubmit={(e) => void turnOff(e)} className="space-y-2">
          <p className="text-sm text-emerald-300 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" aria-hidden="true" /> Two-factor login is on.
          </p>
          {appPasswordWarning && (
            <p className="text-xs text-amber-200" role="status">
              {appPasswordWarning}
            </p>
          )}
          {codes.length > 0 && (
            <div className="rounded border border-amber-500/40 p-3 space-y-2" role="status">
              <p className="text-xs text-amber-200">Save these recovery codes now. Each works once, and they are not shown again.</p>
              <ul className="grid grid-cols-2 gap-1 font-mono text-sm text-slate-100 select-all">
                {codes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <button type="button" className={button} onClick={() => setCodes([])}>
                I have saved them
              </button>
            </div>
          )}
          {remaining !== null && codes.length === 0 && (
            <p className="text-xs text-slate-400">
              Recovery codes left: {remaining}.{' '}
              <button type="button" className="underline" disabled={busy} onClick={() => void regenerate()}>
                Generate new codes
              </button>
            </p>
          )}
          <label htmlFor="twofa-password" className="block text-xs text-slate-300">
            Current password (to turn it off)
          </label>
          <div className="flex gap-2">
            <input
              id="twofa-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={input}
            />
            <button type="submit" className={button} disabled={busy}>
              Turn off
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
