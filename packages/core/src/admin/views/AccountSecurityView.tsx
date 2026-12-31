import { brandStyle } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { passkeyErrorText } from '../passkey-error';
import { Fingerprint, KeyRound, UserCog } from 'lucide-react';
import { TwoFactorCard } from '../components/TwoFactorCard';
import { SessionsCard } from '../components/SessionsCard';
import { LoginHistoryCard } from '../components/LoginHistoryCard';
import { formDialog, promptDialog } from '../components/Dialog';
import type { AdminUser, SiteBrandingSettings } from '../types';

interface AppPasswordItem {
  id: string;
  name: string;
  kind?: string;
  scopes?: string[] | null;
  expiresAt?: string | null;
  lastUsedAt: string | null;
  lastUsedIp?: string | null;
  createdAt: string;
}

interface PasskeyItem {
  id: string;
  name: string;
  credentialId: string;
  createdAt: string;
}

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

/** Adding a way to sign in asks for the current password again (security follow-up F4). */
function askCurrentPassword(): Promise<string | null> {
  return promptDialog({
    title: 'Confirm your password',
    message: 'Adding a way to sign in needs your current password.',
    label: 'Current password',
    secret: true,
    confirmText: 'Continue',
  });
}

/** Own name and password. Needs the current password to set a new one; other browsers are signed out. */
function ProfileCard({ user, settings }: { user: AdminUser; settings: SiteBrandingSettings }) {
  const [name, setName] = useState(user.displayName || '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [endApps, setEndApps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const wantsPassword = next.length > 0 || current.length > 0 || again.length > 0;
    if (wantsPassword) {
      if (!current) return setMessage({ ok: false, text: 'Enter your current password.' });
      if (next !== again) return setMessage({ ok: false, text: 'The new password and the repeat do not match.' });
    }
    const body: Record<string, string | boolean> = {};
    if (name.trim() && name.trim() !== user.displayName) body.displayName = name.trim();
    if (wantsPassword) {
      body.currentPassword = current;
      body.newPassword = next;
      if (endApps) body.endApplicationPasswords = true;
    }
    if (Object.keys(body).length === 0) return setMessage({ ok: false, text: 'Nothing to save yet.' });
    setBusy(true);
    try {
      const res = await fetch('/api/v1/auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not save.');
      setCurrent('');
      setNext('');
      setAgain('');
      setEndApps(false);
      setMessage({
        ok: true,
        text: wantsPassword
          ? 'Saved. Your password is changed and you are signed out on other devices.'
          : 'Saved. Your new name shows after the page is reloaded.',
      });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };

  const changeEmail = async () => {
    const values = await formDialog({
      title: 'Change your email',
      message: 'If this site can send email, we send a link to the new address and your email changes when you open it.',
      fields: [
        { name: 'email', label: 'New email', required: true },
        { name: 'password', label: 'Current password', required: true, secret: true },
      ],
      confirmText: 'Change email',
    });
    if (!values) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/v1/auth/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      const json = (await res.json().catch(() => ({}))) as { data?: { message: string }; error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not change your email.');
      setMessage({ ok: true, text: json.data?.message ?? 'Saved.' });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not change your email.' });
    } finally {
      setBusy(false);
    }
  };

  const input = 'w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm';
  return (
    <form onSubmit={submit} className="rounded-3xl glass p-6 space-y-4">
      <div>
        <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <UserCog className="w-4 h-4 text-emerald-400" aria-hidden="true" /> Your name and password
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Your email is {user.email}.{' '}
          <button type="button" className="underline text-slate-200" disabled={busy} onClick={() => void changeEmail()}>
            Change email
          </button>
          {' '}Leave the password boxes empty to keep your password.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-slate-300 sm:col-span-2">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className={`${input} mt-1`} />
        </label>
        <label className="block text-xs text-slate-300 sm:col-span-2">
          Current password
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={`${input} mt-1`} />
        </label>
        <label className="block text-xs text-slate-300">
          New password
          <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={`${input} mt-1`} />
          <span className="text-slate-500">At least 8 characters with a capital letter, a small letter and a number.</span>
        </label>
        <label className="block text-xs text-slate-300">
          Repeat new password
          <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={`${input} mt-1`} />
        </label>
        <label className="flex items-start gap-2 text-xs text-slate-300 sm:col-span-2">
          <input type="checkbox" checked={endApps} onChange={(e) => setEndApps(e.target.checked)} className="mt-0.5" />
          <span>Also end my application passwords (apps and scripts that use them must be given a new one).</span>
        </label>
      </div>
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`text-sm ${message.ok ? 'text-emerald-300' : 'text-red-300'}`}>
          {message.text}
        </p>
      )}
      <button type="submit" disabled={busy} className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
        {busy ? 'Saving...' : 'Save'}
      </button>
    </form>
  );
}

interface AccountSecurityViewProps {
  user: AdminUser;
  settings: SiteBrandingSettings;
}

/**
 * The signed-in user's own sign-in security: app passwords, two-factor and passkeys.
 * Open to every role (scan B21); the API routes only need a session and act on the caller.
 */
export function AccountSecurityView({ user, settings }: AccountSecurityViewProps) {
  const [error, setError] = useState<string | null>(null);
  const [appPasswords, setAppPasswords] = useState<AppPasswordItem[]>([]);
  const [appPassName, setAppPassName] = useState('');
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [creatingAppPass, setCreatingAppPass] = useState(false);
  const [appPassScopes, setAppPassScopes] = useState<string[]>([]);
  const [appPassExpiryDays, setAppPassExpiryDays] = useState('90');
  const [appPassBearer, setAppPassBearer] = useState(false);
  const [passkeysList, setPasskeysList] = useState<PasskeyItem[]>([]);
  const [passkeyName, setPasskeyName] = useState('');
  const [creatingPasskey, setCreatingPasskey] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [appPassRes, passkeysRes] = await Promise.all([
        fetch('/api/v1/auth/app-passwords'),
        fetch('/api/v1/auth/passkeys'),
      ]);
      if (!appPassRes.ok || !passkeysRes.ok) throw new Error('Could not load your sign-in methods.');
      const appPassJson = (await appPassRes.json()) as { success: boolean; data?: AppPasswordItem[] };
      const passkeysJson = (await passkeysRes.json()) as { success: boolean; data?: PasskeyItem[] };
      if (appPassJson.success && appPassJson.data) setAppPasswords(appPassJson.data);
      if (passkeysJson.success && passkeysJson.data) setPasskeysList(passkeysJson.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your sign-in methods.');
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
          <UserCog className="w-6 h-6 text-emerald-400" aria-hidden="true" /> My account
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Signed in as <strong className="text-slate-200">{user.displayName || user.username}</strong> ({user.email}). Manage how you sign in.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <ProfileCard user={user} settings={settings} />

      {/* Application Passwords (Basic Auth REST API Tokens) */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-400" /> Application Passwords
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Generate non-cookie API tokens for external integrations via HTTP Basic Auth (
              <code>username:token</code>).
            </p>
          </div>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!appPassName.trim()) return;
            const password = await askCurrentPassword();
            if (!password) return;
            setCreatingAppPass(true);
            setGeneratedToken(null);
            try {
              const res = await fetch(appPassBearer ? '/api/v1/auth/api-tokens' : '/api/v1/auth/app-passwords', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: appPassName.trim(),
                  password,
                  ...(appPassScopes.length ? { scopes: appPassScopes } : {}),
                  ...(appPassExpiryDays ? { expiresInDays: Number(appPassExpiryDays) } : {}),
                }),
              });
              const json = (await res.json()) as {
                success: boolean;
                data?: { token: string };
                error?: { message?: string };
              };
              if (res.ok && json.success && json.data) {
                setGeneratedToken(json.data.token);
                setAppPassName('');
                setError(null);
                await loadData();
              } else {
                setError(json.error?.message ?? 'Could not create the application password.');
              }
            } finally {
              setCreatingAppPass(false);
            }
          }}
          className="flex flex-wrap gap-2"
        >
          <input
            type="text"
            value={appPassName}
            onChange={(e) => setAppPassName(e.target.value)}
            aria-label="Application password name"
            placeholder="New application password name (e.g. Zapier Sync)"
            className="flex-1 min-w-[220px] px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={creatingAppPass || !appPassName.trim()}
            className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            {creatingAppPass ? 'Generating...' : 'Generate Token'}
          </button>
        </form>

        <div className="space-y-2">
          <label className="flex min-h-6 items-center gap-2 text-xs text-slate-300">
            <input type="checkbox" checked={appPassBearer} onChange={(e) => setAppPassBearer(e.target.checked)} className="h-4 w-4 shrink-0" />
            Bearer API token (mayo_pat_…) instead of an application password — scopes required, expires in at most 365 days
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            Expires after
            <input type="number" min={1} max={appPassBearer ? 365 : 3650} value={appPassExpiryDays}
              onChange={(e) => setAppPassExpiryDays(e.target.value)} aria-label="Expiry in days"
              className="w-20 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100" />
            days (blank = never, application passwords only)
          </label>
          <fieldset>
            <legend className="text-xs text-slate-400">Scopes — leave all unchecked for full access (application passwords only). A scoped credential can never do more than you can, and loses access if your role is reduced.</legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1.5 mt-1">
              {user.permissions.map((perm) => (
                <label key={perm} className="flex min-h-6 items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={appPassScopes.includes(perm)} className="h-4 w-4 shrink-0"
                    onChange={(e) => setAppPassScopes((prev) => e.target.checked ? [...prev, perm] : prev.filter((s) => s !== perm))} />
                  {perm}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        {generatedToken && (
          <div className="p-3.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-sm text-emerald-200 space-y-1">
            <p className="font-semibold">New Application Password (copy now — shown once):</p>
            <code className="block px-3 py-2 rounded bg-slate-950 text-emerald-300 font-mono text-xs select-all">
              {generatedToken}
            </code>
          </div>
        )}

        {appPasswords.length > 0 && (
          <div className="divide-y divide-slate-800 border-t border-slate-800 pt-2">
            {appPasswords.map((ap) => (
              <div key={ap.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium text-slate-200">{ap.name}</p>
                  <p className="text-xs text-slate-400">
                    Created {new Date(ap.createdAt).toLocaleDateString()}
                    {ap.lastUsedAt
                      ? ` · Last used ${new Date(ap.lastUsedAt).toLocaleDateString()}${ap.lastUsedIp ? ` from ${ap.lastUsedIp}` : ''}`
                      : ' · Never used'}
                    {ap.expiresAt ? ` · Expires ${new Date(ap.expiresAt).toLocaleDateString()}` : ''}
                    {ap.kind === 'bearer' ? ' · Bearer token' : ''}
                    {ap.scopes?.length ? ` · Scopes: ${ap.scopes.join(', ')}` : ' · Full access'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const password = await askCurrentPassword();
                    if (!password) return;
                    const res = await fetch(`/api/v1/auth/${ap.kind === 'bearer' ? 'api-tokens' : 'app-passwords'}/${ap.id}/rotate`, {
                      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
                    });
                    const json = (await res.json()) as { success: boolean; data?: { token: string }; error?: { message?: string } };
                    if (res.ok && json.success && json.data) { setGeneratedToken(json.data.token); setError(null); }
                    else setError(json.error?.message ?? 'Could not rotate the credential.');
                    await loadData();
                  }}
                  className="px-2.5 py-1 rounded text-xs text-amber-300 hover:bg-amber-500/10"
                >
                  Rotate
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await fetch(`/api/v1/auth/app-passwords/${ap.id}`, { method: 'DELETE' });
                    await loadData();
                  }}
                  className="px-2.5 py-1 rounded text-xs text-red-400 hover:bg-red-500/10"
                >
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <TwoFactorCard />

      <SessionsCard />
      <LoginHistoryCard />

      {/* Passkeys (WebAuthn) */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Fingerprint className="w-4 h-4 text-emerald-400" /> Passkeys (WebAuthn)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Register hardware security keys or biometric passkeys for passwordless admin sign-in.
          </p>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!passkeyName.trim() || !window.PublicKeyCredential) return;
            const password = await askCurrentPassword();
            if (!password) return;
            setCreatingPasskey(true);
            setError(null);
            try {
              const optRes = await fetch('/api/v1/auth/passkeys/register/options', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password }),
              });
              if (!optRes.ok) {
                const failure = (await optRes.json().catch(() => ({}))) as { error?: { message?: string } };
                throw new Error(failure.error?.message ?? 'Could not start passkey setup.');
              }
              const optJson = (await optRes.json()) as {
                data?: {
                  challenge: string;
                  rp: { name: string; id: string };
                  user: { id: string; name: string; displayName: string };
                  pubKeyCredParams: PublicKeyCredentialParameters[];
                  authenticatorSelection: AuthenticatorSelectionCriteria;
                  attestation: AttestationConveyancePreference;
                  timeout: number;
                };
              };
              if (!optRes.ok || !optJson.data) throw new Error('Failed to start registration.');

              const cred = (await navigator.credentials.create({
                publicKey: {
                  challenge: fromBase64Url(optJson.data.challenge),
                  rp: optJson.data.rp,
                  user: {
                    id: fromBase64Url(optJson.data.user.id),
                    name: optJson.data.user.name,
                    displayName: optJson.data.user.displayName,
                  },
                  pubKeyCredParams: optJson.data.pubKeyCredParams,
                  authenticatorSelection: optJson.data.authenticatorSelection,
                  attestation: optJson.data.attestation,
                  timeout: optJson.data.timeout,
                },
              })) as PublicKeyCredential | null;

              if (!cred) throw new Error('Passkey creation was cancelled.');
              // The server verifies the raw attestation and extracts the key itself.
              const resp = cred.response as AuthenticatorAttestationResponse;

              const verifyRes = await fetch('/api/v1/auth/passkeys/register/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: passkeyName.trim(),
                  clientDataJSON: toBase64Url(resp.clientDataJSON),
                  attestationObject: toBase64Url(resp.attestationObject),
                }),
              });
              if (!verifyRes.ok) throw new Error('Failed to register passkey.');
              setPasskeyName('');
              await loadData();
            } catch (err) {
              setError(passkeyErrorText(err, 'Unable to register passkey.'));
            } finally {
              setCreatingPasskey(false);
            }
          }}
          className="flex flex-wrap gap-2"
        >
          <input
            type="text"
            value={passkeyName}
            onChange={(e) => setPasskeyName(e.target.value)}
            aria-label="Passkey name"
            placeholder="Passkey label (e.g. MacBook Touch ID)"
            className="flex-1 min-w-[220px] px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={creatingPasskey || !passkeyName.trim()}
            className="px-4 py-2 rounded text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50"
          >
            {creatingPasskey ? 'Registering...' : 'Register Passkey'}
          </button>
        </form>

        {passkeysList.length > 0 && (
          <div className="divide-y divide-slate-800 border-t border-slate-800 pt-2">
            {passkeysList.map((pk) => (
              <div key={pk.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium text-slate-200">{pk.name}</p>
                  <p className="text-xs text-slate-400 font-mono">
                    ID: {pk.credentialId.slice(0, 18)}... · Added{' '}
                    {new Date(pk.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await fetch(`/api/v1/auth/passkeys/${pk.id}`, { method: 'DELETE' });
                    await loadData();
                  }}
                  className="px-2.5 py-1 rounded text-xs text-red-400 hover:bg-red-500/10"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
