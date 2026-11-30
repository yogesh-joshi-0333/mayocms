import { brandStyle } from '../../shared/contrast';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Fingerprint, KeyRound, Loader2, Plus, Trash2, Users, X } from 'lucide-react';
import { TwoFactorCard } from '../components/TwoFactorCard';
import type { AdminUser, ManagedUser, RoleOption, SiteBrandingSettings } from '../types';

interface AppPasswordItem {
  id: string;
  name: string;
  lastUsedAt: string | null;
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

interface UsersViewProps {
  currentUser: AdminUser;
  settings: SiteBrandingSettings;
}

export function UsersView({ currentUser, settings }: UsersViewProps) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  // Create form state
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('editor');
  const [creating, setCreating] = useState(false);

  // Application Passwords state
  const [appPasswords, setAppPasswords] = useState<AppPasswordItem[]>([]);
  const [appPassName, setAppPassName] = useState('');
  const [generatedToken, setGeneratedToken] = useState<string | null>(null);
  const [creatingAppPass, setCreatingAppPass] = useState(false);

  // Passkeys (WebAuthn) state
  const [passkeysList, setPasskeysList] = useState<PasskeyItem[]>([]);
  const [passkeyName, setPasskeyName] = useState('');
  const [creatingPasskey, setCreatingPasskey] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [usersRes, rolesRes, appPassRes, passkeysRes] = await Promise.all([
        fetch('/api/v1/users'),
        fetch('/api/v1/users/roles'),
        fetch('/api/v1/auth/app-passwords'),
        fetch('/api/v1/auth/passkeys'),
      ]);

      const usersJson = (await usersRes.json()) as {
        success: boolean;
        data?: { items: ManagedUser[] };
        error?: { message: string };
      };
      const rolesJson = (await rolesRes.json()) as {
        success: boolean;
        data?: { items: RoleOption[] };
        error?: { message: string };
      };

      if (!usersRes.ok || !usersJson.success || !usersJson.data) {
        throw new Error(usersJson.error?.message ?? 'Failed to load users.');
      }
      if (!rolesRes.ok || !rolesJson.success || !rolesJson.data) {
        throw new Error(rolesJson.error?.message ?? 'Failed to load roles.');
      }

      setUsers(usersJson.data.items);
      setRoles(rolesJson.data.items);

      if (appPassRes.ok) {
        const appPassJson = (await appPassRes.json()) as {
          success: boolean;
          data?: AppPasswordItem[];
        };
        if (appPassJson.success && appPassJson.data) {
          setAppPasswords(appPassJson.data);
        }
      }
      if (passkeysRes.ok) {
        const passkeysJson = (await passkeysRes.json()) as {
          success: boolean;
          data?: PasskeyItem[];
        };
        if (passkeysJson.success && passkeysJson.data) {
          setPasskeysList(passkeysJson.data);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load user directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, displayName, password, roleId }),
      });
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string };
      };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to create user.');
      }
      setShowModal(false);
      setUsername('');
      setEmail('');
      setDisplayName('');
      setPassword('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error creating user.');
    } finally {
      setCreating(false);
    }
  };

  const handleRoleChange = async (userId: string, nextRoleId: string) => {
    try {
      const res = await fetch(`/api/v1/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId: nextRoleId }),
      });
      if (!res.ok) {
        const json = (await res.json()) as { error?: { message: string } };
        throw new Error(json.error?.message ?? 'Failed to update role.');
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role.');
    }
  };

  const handleDelete = async (userId: string) => {
    try {
      const res = await fetch(`/api/v1/users/${userId}`, { method: 'DELETE' });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to delete user.');
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete user.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Users className="w-6 h-6 text-emerald-400" /> Users & Roles
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Create accounts and assign role-based permissions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white transition shrink-0"
          style={brandStyle(settings.primaryColor)}
        >
          <Plus className="w-4 h-4" /> Add User
        </button>
      </div>

      {error && (
        <div className="p-3.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading users...
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs uppercase text-slate-400 bg-slate-900">
              <tr>
                <th className="px-5 py-3.5">User</th>
                <th className="px-5 py-3.5">Email</th>
                <th className="px-5 py-3.5">Role</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-slate-100">{u.displayName}</p>
                    <p className="text-xs text-slate-400">@{u.username}</p>
                  </td>
                  <td className="px-5 py-3.5 text-slate-300">{u.email}</td>
                  <td className="px-5 py-3.5">
                    <select
                      aria-label={`Role for ${u.username}`}
                      value={u.roleId}
                      disabled={u.id === currentUser.id}
                      onChange={(e) => void handleRoleChange(u.id, e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 text-xs disabled:opacity-50"
                    >
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-5 py-3.5">
                    <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-400">
                      {u.status}
                    </span>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(u.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition"
                        aria-label={`Delete ${u.username}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-100">Create New User</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-white"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateUser(e)} className="space-y-4">
              <div>
                <label htmlFor="users-username" className="block text-xs font-medium text-slate-300 mb-1">Username</label>
                <input id="users-username"
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="jdoe"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="users-display-name" className="block text-xs font-medium text-slate-300 mb-1">Display Name</label>
                <input id="users-display-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Jane Doe"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="users-email" className="block text-xs font-medium text-slate-300 mb-1">Email</label>
                <input id="users-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="jane@example.com"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="users-password" className="block text-xs font-medium text-slate-300 mb-1">Password</label>
                <input id="users-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min 8 chars, A-z & 0-9"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="users-role" className="block text-xs font-medium text-slate-300 mb-1">Role</label>
                <select id="users-role"
                  value={roleId}
                  onChange={(e) => setRoleId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.primaryColor)}
                >
                  {creating ? 'Creating...' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Application Passwords (Basic Auth REST API Tokens) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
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
            setCreatingAppPass(true);
            setGeneratedToken(null);
            try {
              const res = await fetch('/api/v1/auth/app-passwords', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: appPassName.trim() }),
              });
              const json = (await res.json()) as {
                success: boolean;
                data?: { token: string };
              };
              if (res.ok && json.success && json.data) {
                setGeneratedToken(json.data.token);
                setAppPassName('');
                await loadData();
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
            placeholder="New application password name (e.g. Zapier Sync)"
            className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={creatingAppPass || !appPassName.trim()}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.primaryColor)}
          >
            {creatingAppPass ? 'Generating...' : 'Generate Token'}
          </button>
        </form>

        {generatedToken && (
          <div className="p-3.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-sm text-emerald-200 space-y-1">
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
                      ? ` · Last used ${new Date(ap.lastUsedAt).toLocaleDateString()}`
                      : ' · Never used'}
                  </p>
                </div>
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

      {/* Passkeys (WebAuthn) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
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
            setCreatingPasskey(true);
            setError(null);
            try {
              const optRes = await fetch('/api/v1/auth/passkeys/register/options', {
                method: 'POST',
              });
              const optJson = (await optRes.json()) as {
                data?: {
                  challenge: string;
                  rp: { name: string; id: string };
                  user: { id: string; name: string; displayName: string };
                  pubKeyCredParams: PublicKeyCredentialParameters[];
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
                  timeout: optJson.data.timeout,
                },
              })) as PublicKeyCredential | null;

              if (!cred) throw new Error('Passkey creation was cancelled.');
              const resp = cred.response as AuthenticatorAttestationResponse;
              const spki = resp.getPublicKey?.();
              if (!spki) throw new Error('Browser did not return SPKI public key.');

              const verifyRes = await fetch('/api/v1/auth/passkeys/register/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  name: passkeyName.trim(),
                  credentialId: cred.id,
                  publicKeySpki: toBase64Url(spki),
                  algorithm: resp.getPublicKeyAlgorithm?.() ?? -7,
                  challenge: optJson.data.challenge,
                }),
              });
              if (!verifyRes.ok) throw new Error('Failed to register passkey.');
              setPasskeyName('');
              await loadData();
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Unable to register passkey.');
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
            placeholder="Passkey label (e.g. MacBook Touch ID)"
            className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
          <button
            type="submit"
            disabled={creatingPasskey || !passkeyName.trim()}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50"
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
