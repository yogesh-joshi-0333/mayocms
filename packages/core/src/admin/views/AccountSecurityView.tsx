import { PasswordInput } from '../components/PasswordInput';
import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { useCallback, useEffect, useState } from 'react';
import { passkeyErrorText } from '../passkey-error';
import { Fingerprint, KeyRound, UserCog } from 'lucide-react';
import { TwoFactorCard } from '../components/TwoFactorCard';
import { SessionsCard } from '../components/SessionsCard';
import { LoginHistoryCard } from '../components/LoginHistoryCard';
import { confirmDialog, formDialog, promptDialog } from '../components/Dialog';
import { permissionLabel } from '../components/RolesSection';
import type { AdminUser, SiteBrandingSettings } from '../types';
import { BusyButton } from '../components/BusyButton';
import { adminDate, adminDateTime } from '../admin-dates';

interface AppPasswordItem {
  id: string;
  name: string;
  kind?: string;
  scopes?: string[] | null;
  expiresAt?: string | null;
  expired: boolean;
  lastUsedAt: string | null;
  lastUsedIp?: string | null;
  createdAt: string;
}

interface PasskeyItem {
  id: string;
  name: string;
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

/** What the form sends. Every choice on it must be in here: a dropped limit would make a full-access password. */
export function appPasswordRequest(choice: { name: string; password: string; expiry: string; bearer: boolean; scopes: string[] }): { url: string; body: Record<string, unknown> } {
  return {
    url: choice.bearer ? '/api/v1/auth/api-tokens' : '/api/v1/auth/app-passwords',
    body: {
      name: choice.name.trim(),
      password: choice.password,
      ...(choice.expiry ? { expiresInDays: Number(choice.expiry) } : {}),
      ...(choice.scopes.length > 0 ? { scopes: choice.scopes } : {}),
    },
  };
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
  const [avatar, setAvatar] = useState(user.avatarUrl || '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [endApps, setEndApps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null | false>(false);
  useEffect(() => { void fetch('/api/v1/auth/email/pending').then(async (r) => { const j = (await r.json().catch(() => ({}))) as { data?: { pending: boolean; expiresAt: string | null } }; if (j.data?.pending) setPendingEmail(j.data.expiresAt); }).catch(() => undefined); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const wantsPassword = next.length > 0 || current.length > 0 || again.length > 0;
    if (wantsPassword) {
      if (!current) return setMessage({ ok: false, text: 'Enter your current password.' });
      if (next !== again) return setMessage({ ok: false, text: 'The new password and the repeat do not match.' });
    }
    const body: Record<string, string | boolean | null> = {};
    if (name.trim() && name.trim() !== user.displayName) body.displayName = name.trim();
    if (avatar.trim() !== (user.avatarUrl || '')) body.avatarUrl = avatar.trim() || null;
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
      setMessage({ ok: false, text: plainErrorMessage(err, 'Could not save.') });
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
      const pending = await fetch('/api/v1/auth/email/pending').then(async (r) => (await r.json().catch(() => ({}))) as { data?: { pending: boolean; expiresAt: string | null } }).catch(() => null);
      setPendingEmail(pending?.data?.pending ? pending.data.expiresAt : false);
    } catch (err) {
      setMessage({ ok: false, text: plainErrorMessage(err, 'Could not change your email.') });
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
        {pendingEmail !== false && (
          <p role="status" className="text-xs text-amber-300 mt-1">
            An email change is waiting{pendingEmail ? ` (link works until ${adminDateTime(pendingEmail)})` : ''}.{' '}
            <button type="button" className="underline" disabled={busy} onClick={() => { setBusy(true); void fetch('/api/v1/auth/email/pending', { method: 'DELETE' }).then(async (res) => { if (!res.ok) throw new Error(await failureMessage(res, 'Could not cancel the email change.')); setPendingEmail(false); setMessage({ ok: true, text: 'Email change cancelled. The link no longer works.' }); }).catch((err: unknown) => setMessage({ ok: false, text: plainErrorMessage(err, 'Could not cancel the email change.') })).finally(() => setBusy(false)); }}>
              Cancel it
            </button>
          </p>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-slate-300 sm:col-span-2">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} className={`${input} mt-1`} />
        </label>
        <label className="block text-xs text-slate-300 sm:col-span-2">
          Your picture address (leave empty for no picture)
          <input
            value={avatar}
            onChange={(e) => setAvatar(e.target.value)}
            maxLength={500}
            placeholder="https://example.com/me.png"
            className={`${input} mt-1`}
          />
          <span className="text-slate-500">An https picture, or one on this site starting with /. It shows next to your name.</span>
        </label>
        <label className="block text-xs text-slate-300 sm:col-span-2">
          Current password
          <PasswordInput aria-label="Current password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={`${input} mt-1`} />
        </label>
        <label className="block text-xs text-slate-300">
          New password
          <PasswordInput aria-label="New password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} className={`${input} mt-1`} />
          <span className="text-slate-500">At least 8 characters with a capital letter, a small letter and a number.</span>
        </label>
        <label className="block text-xs text-slate-300">
          Repeat new password
          <PasswordInput aria-label="Repeat new password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className={`${input} mt-1`} />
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
/**
 * Rename one application password or passkey. Never throws: a non-JSON answer
 * (a proxy or server error page) or a network failure comes back as a plain
 * message the screen can show, instead of silence.
 */
export async function renameSignInMethod(
  kind: 'app-passwords' | 'passkeys',
  id: string,
  name: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: true; warning: string | null } | { ok: false; message: string }> {
  try {
    const res = await fetchFn(`/api/v1/auth/${kind}/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const json = (await res.json()) as { success: boolean; data?: { warning?: string }; error?: { message?: string } };
    if (!res.ok || !json.success) return { ok: false, message: json.error?.message ?? 'Could not rename it.' };
    return { ok: true, warning: json.data?.warning ?? null };
  } catch (err) {
    return { ok: false, message: plainErrorMessage(err, 'Could not rename it. Check your connection and try again.') };
  }
}

export function AccountSecurityView({ user, settings }: AccountSecurityViewProps) {
  const [error, setError] = useState<string | null>(null);
  const [appPasswords, setAppPasswords] = useState<AppPasswordItem[]>([]);
  const [appPassName, setAppPassName] = useState('');
  const [appPassExpiry, setAppPassExpiry] = useState('');
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [appPassWarning, setAppPassWarning] = useState<string | null>(null);
  const [creatingAppPass, setCreatingAppPass] = useState(false);
  const [appPassScopes, setAppPassScopes] = useState<string[]>([]);
  const [appPassBearer, setAppPassBearer] = useState(false);
  const [passkeysList, setPasskeysList] = useState<PasskeyItem[]>([]);
  const [passkeyName, setPasskeyName] = useState('');
  const [creatingPasskey, setCreatingPasskey] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [appPassRes, passkeysRes, summaryRes] = await Promise.all([
        fetch('/api/v1/auth/app-passwords'),
        fetch('/api/v1/auth/passkeys'),
        fetch('/api/v1/auth/security-summary'),
      ]);
      if (summaryRes.ok) {
        const summaryJson = (await summaryRes.json()) as {
          data?: { twoFactorEnabled: boolean; passkeys: number; applicationPasswords: { live: number }; sessions: number };
        };
        const d = summaryJson.data;
        if (d) {
          setSummary(
            `Two-factor ${d.twoFactorEnabled ? 'on' : 'off'} · ${d.passkeys} passkey${d.passkeys === 1 ? '' : 's'} · ` +
              `${d.applicationPasswords.live} live application password${d.applicationPasswords.live === 1 ? '' : 's'} · ` +
              `${d.sessions} signed-in session${d.sessions === 1 ? '' : 's'}`
          );
        }
      }
      if (!appPassRes.ok || !passkeysRes.ok) throw new Error('Could not load your sign-in methods.');
      const appPassJson = (await appPassRes.json()) as { success: boolean; data?: AppPasswordItem[] };
      const passkeysJson = (await passkeysRes.json()) as { success: boolean; data?: PasskeyItem[] };
      if (appPassJson.success && appPassJson.data) setAppPasswords(appPassJson.data);
      if (passkeysJson.success && passkeysJson.data) setPasskeysList(passkeysJson.data);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not load your sign-in methods.'));
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);


  const handleRename = async (kind: 'app-passwords' | 'passkeys', id: string, current: string) => {
    const next = await promptDialog({
      title: kind === 'passkeys' ? 'Rename this passkey' : 'Rename this application password',
      message: 'Only the name changes; it keeps working.',
      label: 'New name',
      defaultValue: current,
      confirmText: 'Rename',
    });
    if (!next?.trim() || next.trim() === current) return;
    const result = await renameSignInMethod(kind, id, next.trim());
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(result.warning);
    await loadData();
  };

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

      {summary && (
        <p role="status" className="text-sm text-slate-300">
          {summary}
        </p>
      )}

      <ProfileCard user={user} settings={settings} />

      <div className="rounded-3xl glass p-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-100">Your data</h2>
          <p className="text-xs text-slate-400 mt-0.5">Download everything this site holds about you, as a JSON file.</p>
        </div>
        <a
          href="/api/v1/auth/export"
          download="personal-data.json"
          className="px-4 py-2 rounded text-sm font-semibold text-white"
          style={brandStyle(settings.adminColor)}
        >
          Download my data
        </a>
      </div>

      {/* Application Passwords (Basic Auth REST API Tokens) */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-blue-400" /> Application Passwords
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              For an app or service that signs in as you, so it never needs your real password. It signs in with your username and this password.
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
              const request = appPasswordRequest({ name: appPassName, password, expiry: appPassExpiry, bearer: appPassBearer, scopes: appPassScopes });
              const res = await fetch(request.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request.body),
              });
              const json = (await res.json()) as {
                success: boolean;
                data?: { token: string; warning?: string };
                error?: { message?: string };
              };
              if (res.ok && json.success && json.data) {
                setGeneratedToken(json.data.token);
                setAppPassWarning(json.data.warning ?? null);
                setAppPassName('');
                setAppPassScopes([]);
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
          <select
            value={appPassExpiry}
            onChange={(e) => setAppPassExpiry(e.target.value)}
            aria-label="Application password expiry"
            className="px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          >
            {!appPassBearer && <option value="">Never expires</option>}
            <option value="30">Expires in 30 days</option>
            <option value="90">Expires in 90 days</option>
            <option value="365">Expires in a year</option>
          </select>
          <button
            type="submit"
            disabled={creatingAppPass || !appPassName.trim() || (appPassBearer && appPassScopes.length === 0)}
            className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            {creatingAppPass ? 'Creating…' : appPassBearer ? 'Create token' : 'Create password'}
          </button>
        </form>

        <details className="text-xs text-slate-300">
          <summary className="cursor-pointer min-h-6">
            More options: {appPassScopes.length === 0 ? 'full access' : `limited to ${appPassScopes.length} permission${appPassScopes.length === 1 ? '' : 's'}`}
            {appPassBearer ? ', bearer token' : ''}
          </summary>
          <div className="space-y-3 pt-2">
            <fieldset>
              <legend className="text-xs text-slate-400">
                Tick what it may do. With nothing ticked it can do everything you can. It can never do more than you, also when your role changes later.
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1.5 mt-1">
                {user.permissions.map((perm) => (
                  <label key={perm} className="flex min-h-6 items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={appPassScopes.includes(perm)} className="h-4 w-4 shrink-0"
                      onChange={(e) => setAppPassScopes((prev) => e.target.checked ? [...prev, perm] : prev.filter((s) => s !== perm))} />
                    {permissionLabel(perm)}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex min-h-6 items-center gap-2">
              <input type="checkbox" checked={appPassBearer} className="h-4 w-4 shrink-0"
                onChange={(e) => { setAppPassBearer(e.target.checked); if (e.target.checked && !appPassExpiry) setAppPassExpiry('90'); }} />
              Make a bearer token (mayo_pat_…) for tools that ask for one. It needs at least one ticked permission and always expires.
            </label>
          </div>
        </details>

        {generatedToken && (
          <div className="p-3.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 text-sm text-emerald-200 space-y-1">
            <p className="font-semibold">Copy it now. It is shown only once:</p>
            <code className="block px-3 py-2 rounded bg-slate-950 text-emerald-300 font-mono text-xs select-all">
              {generatedToken}
            </code>
            {appPassWarning && <p className="text-amber-200">{appPassWarning}</p>}
          </div>
        )}

        {appPasswords.some((ap) => ap.expiresAt && new Date(ap.expiresAt).getTime() <= Date.now()) && (
          <BusyButton type="button" className="px-3 py-1.5 rounded text-xs bg-slate-800 text-slate-100" onClick={async () => { await fetch('/api/v1/auth/app-passwords/expired', { method: 'DELETE' }); await loadData(); }}>
            Clear expired application passwords
          </BusyButton>
        )}
        {appPasswords.length > 0 && (
          <div className="divide-y divide-slate-800 border-t border-slate-800 pt-2">
            {appPasswords.map((ap) => (
              <div key={ap.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium text-slate-200">{ap.name}</p>
                  <p className="text-xs text-slate-400">
                    Created {adminDate(ap.createdAt)}
                    {ap.lastUsedAt
                      ? ` · Last used ${adminDate(ap.lastUsedAt)}${ap.lastUsedIp ? ` from ${ap.lastUsedIp}` : ''}`
                      : ' · Never used'}
                    {ap.kind === 'bearer' ? ' · Bearer token' : ''}
                    {ap.scopes?.length ? ` · Limited to: ${ap.scopes.map(permissionLabel).join(', ')}` : ' · Full access'}
                    {ap.expired
                      ? ' · Expired — revoke it or make a new one'
                      : ap.expiresAt
                        ? ` · Expires ${adminDate(ap.expiresAt)}`
                        : ' · Never expires'}
                  </p>
                </div>
                <span className="flex items-center gap-1 shrink-0">
                  <BusyButton onClick={() => handleRename('app-passwords', ap.id, ap.name)} className="px-2.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-500/10">
                    Rename
                  </BusyButton>
                  {ap.expiresAt && (
                    <BusyButton
                      type="button"
                      onClick={async () => {
                        const password = await askCurrentPassword();
                        if (!password) return;
                        const res = await fetch(`/api/v1/auth/app-passwords/${ap.id}/extend`, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ password, days: 30 }),
                        });
                        if (!res.ok) {
                          const failure = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
                          setError(failure.error?.message ?? 'Could not extend this application password.');
                          return;
                        }
                        setError(null);
                        await loadData();
                      }}
                      className="px-2.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-500/10"
                    >
                      Extend 30 days
                    </BusyButton>
                  )}
                  <BusyButton
                    type="button"
                    onClick={async () => {
                      if (!(await confirmDialog({ title: `Revoke “${ap.name}”?`, message: 'The app or service that uses it can no longer sign in. This cannot be undone.', confirmText: 'Revoke', danger: true }))) return;
                      await fetch(`/api/v1/auth/app-passwords/${ap.id}`, { method: 'DELETE' });
                      await loadData();
                    }}
                    className="px-2.5 py-1 rounded text-xs text-red-400 hover:bg-red-500/10"
                  >
                    Revoke
                  </BusyButton>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <TwoFactorCard onChanged={() => void loadData()} />

      <SessionsCard />
      <LoginHistoryCard />

      {/* Passkeys (WebAuthn) */}
      <div className="rounded-3xl glass p-6 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Fingerprint className="w-4 h-4 text-emerald-400" /> Passkeys
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Sign in with your fingerprint, face or a security key instead of a password.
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
                error?: { message?: string };
              };
              if (!optRes.ok || !optJson.data) throw new Error(optJson.error?.message ?? 'Failed to start registration.');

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
              if (!verifyRes.ok) throw new Error(await failureMessage(verifyRes, 'Failed to register passkey.'));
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
            {creatingPasskey ? 'Adding…' : 'Add passkey'}
          </button>
        </form>

        {passkeysList.length > 0 && (
          <div className="divide-y divide-slate-800 border-t border-slate-800 pt-2">
            {passkeysList.map((pk) => (
              <div key={pk.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium text-slate-200">{pk.name}</p>
                  <p className="text-xs text-slate-400">
                    Added {adminDate(pk.createdAt)}
                  </p>
                </div>
                <span className="flex items-center gap-1">
                  <BusyButton
                    type="button"
                    onClick={() => handleRename('passkeys', pk.id, pk.name)}
                    className="px-2.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-500/10"
                  >
                    Rename
                  </BusyButton>
                  <BusyButton
                    type="button"
                    onClick={async () => {
                      if (!(await confirmDialog({ title: `Remove “${pk.name}”?`, message: 'You can no longer sign in with this passkey.', confirmText: 'Remove', danger: true }))) return;
                      await fetch(`/api/v1/auth/passkeys/${pk.id}`, { method: 'DELETE' });
                      await loadData();
                    }}
                    className="px-2.5 py-1 rounded text-xs text-red-400 hover:bg-red-500/10"
                  >
                    Remove
                  </BusyButton>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
