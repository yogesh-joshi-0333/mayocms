import { brandStyle } from '../ui';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, Mail, Pencil, Plus, Trash2, UserCog, Users, X } from 'lucide-react';
import { RolesSection } from '../components/RolesSection';
import { confirmDialog, formDialog } from '../components/Dialog';
import type { AdminUser, ManagedUser, RoleOption, SiteBrandingSettings } from '../types';
import { searchParamFromUrl } from '../command-palette';
import { PageSizeSelect, type AdminPageSize } from '../components/AdminList';

interface UsersViewProps {
  currentUser: AdminUser;
  settings: SiteBrandingSettings;
}

export function UsersView({ currentUser, settings }: UsersViewProps) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  const [roleFilter, setRoleFilter] = useState('');
  // A command palette link lands here with ?search=<username>.
  const [search, setSearch] = useState(() => searchParamFromUrl(window.location.search));
  // While someone types a search, an older answer can arrive last; only the newest one is shown.
  const latestRequest = useRef(0);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  // Create form state
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('editor');
  const [creating, setCreating] = useState(false);

  // Invite
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState('author');
  const [inviting, setInviting] = useState(false);
  const [inviteResult, setInviteResult] = useState<{ email: string; emailed: boolean; link?: string } | null>(null);

  // Application Passwords state


  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const request = ++latestRequest.current;
    try {
      const [usersRes, rolesRes] = await Promise.all([
        fetch(`/api/v1/users?${new URLSearchParams({ page: String(page), perPage: String(perPage), search, ...(roleFilter ? { roleId: roleFilter } : {}) })}`),
        fetch('/api/v1/users/roles'),
      ]);

      const usersJson = (await usersRes.json()) as {
        success: boolean;
        data?: { items: ManagedUser[]; total: number };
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

      if (request !== latestRequest.current) return;
      setUsers(usersJson.data.items);
      setTotal(usersJson.data.total);
      // Deleting the last user of the last page leaves it empty: go back one.
      if (usersJson.data.items.length === 0 && page > 1) setPage(page - 1);
      setRoles(rolesJson.data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load user directory.');
    } finally {
      setLoading(false);
    }
  }, [page, perPage, roleFilter, search]);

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

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setInviting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/users/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail, displayName: inviteName || undefined, roleId: inviteRole }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { emailed: boolean; inviteLink?: string };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to send the invitation.');
      setInviteResult({ email: inviteEmail, emailed: json.data.emailed, link: json.data.inviteLink });
      setInviteEmail('');
      setInviteName('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error sending the invitation.');
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (userId: string, nextRoleId: string) => {
    const user = users.find((x) => x.id === userId);
    const nextName = roles.find((r) => r.id === nextRoleId)?.name ?? 'this role';
    const sure = await confirmDialog({
      title: `Change ${user?.displayName || user?.username || 'this user'} to ${nextName}?`,
      message: 'Their permissions change the next time they load a page.',
      confirmText: `Make ${nextName}`,
    });
    if (!sure) {
      await loadData();
      return;
    }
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
      setNotice(`Role changed to ${nextName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role.');
    }
  };

  /** "Edit" window: name, status and (optionally) a new password. Email and role have their own places. */
  const handleEdit = async (u: ManagedUser) => {
    const isSelf = u.id === currentUser.id;
    const values = await formDialog({
      title: `Edit ${u.displayName || u.username}`,
      message: isSelf ? `Sign-in name: @${u.username}. Change your own email and password under My account.` : `Sign-in name: @${u.username}.`,
      fields: [
        { name: 'displayName', label: 'Name', defaultValue: u.displayName, required: true },
        ...(isSelf ? [] : [{ name: 'email', label: 'Email', defaultValue: u.email, required: true }]),
        ...(isSelf
          ? []
          : [{
              name: 'status',
              label: 'Account',
              defaultValue: u.status,
              options: [
                { value: 'active', label: 'Active (can sign in)' },
                { value: 'suspended', label: 'Switched off (cannot sign in)' },
                ...(u.status === 'pending' ? [{ value: 'pending', label: 'Waiting for the invitation to be accepted' }] : []),
              ],
            }]),
        ...(isSelf
          ? []
          : [{ name: 'password', label: 'Set a new password', placeholder: 'Leave empty to keep the current one', secret: true }]),
      ],
      confirmText: 'Save',
    });
    if (!values) return;
    const body: Record<string, string> = {};
    if (values.displayName.trim() !== u.displayName) body.displayName = values.displayName.trim();
    if (values.email && values.email.trim().toLowerCase() !== u.email) body.email = values.email.trim();
    if (values.status && values.status !== u.status) body.status = values.status;
    if (values.password) body.password = values.password;
    if (Object.keys(body).length === 0) return;
    try {
      const res = await fetch(`/api/v1/users/${u.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not save this user.');
      setError(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this user.');
    }
  };

  const handleDelete = async (userId: string) => {
    const target = users.find((x) => x.id === userId);
    const sure = await confirmDialog({
      title: `Delete ${target?.displayName || target?.username || 'this user'}?`,
      message: 'This account is removed and cannot be undone. If they wrote posts or uploaded files, you will be asked who gets them next.',
      confirmText: 'Delete user',
      danger: true,
    });
    if (!sure) return;
    try {
      type DeleteResult = { success: boolean; error?: { code?: string; message: string; details?: { posts: number; media: number } } };
      let res = await fetch(`/api/v1/users/${userId}`, { method: 'DELETE' });
      let json = (await res.json()) as DeleteResult;
      if (json.error?.code === 'USER_HAS_CONTENT') {
        const owned = json.error.details;
        const answer = await formDialog({
          title: 'Who gets their content?',
          message: `This user has ${owned?.posts ?? 0} post(s) and ${owned?.media ?? 0} media file(s). Nothing is deleted: choose the new owner.`,
          fields: [{ name: 'owner', label: 'New owner', required: true, options: users.filter((u) => u.id !== userId).map((u) => ({ value: u.id, label: u.displayName || u.username })) }],
          confirmText: 'Move and delete user',
        });
        if (!answer?.owner) return;
        res = await fetch(`/api/v1/users/${userId}?reassignTo=${encodeURIComponent(answer.owner)}`, { method: 'DELETE' });
        json = (await res.json()) as DeleteResult;
      }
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
          <p className="text-xs text-slate-400 mt-1">
            <a href="/admin/account" className="inline-flex items-center gap-1 underline hover:text-slate-200">
              <UserCog className="w-3.5 h-3.5" aria-hidden="true" /> Your own two-factor, passkeys and app passwords are under My account
            </a>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setShowModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded text-sm font-semibold text-white transition shrink-0"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-4 h-4" /> Add User
        </button>
        <button
          type="button"
          onClick={() => {
            setInviteResult(null);
            setShowInvite(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 shrink-0"
        >
          <Mail className="w-4 h-4" aria-hidden="true" /> Invite user
        </button>
        </div>
      </div>

      {notice && !error && (
        <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
          {notice}
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
      <input
        type="search"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(1);
        }}
        aria-label="Search users"
        placeholder="Search by name, username or email"
        className="w-full sm:max-w-sm px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
      />
        <select
          aria-label="Filter by role"
          value={roleFilter}
          onChange={(e) => { setRoleFilter(e.target.value); setPage(1); }}
          className="px-3.5 py-2 rounded bg-slate-900 border border-slate-800 text-slate-200 text-sm"
        >
          <option value="">All roles</option>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
        <PageSizeSelect value={perPage} onChange={(size) => { setPerPage(size); setPage(1); }} />
      </div>

      {loading && users.length === 0 ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading users...
        </div>
      ) : (
        <div className="rounded-3xl glass overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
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
                      className="px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-200 text-xs disabled:opacity-50"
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
                  <td className="px-5 py-3.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void handleEdit(u)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/40 transition"
                      aria-label={`Edit ${u.username}`}
                      title="Edit name, switch off, or set a new password"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    {u.id !== currentUser.id && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(u.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition"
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
          {total > perPage && (
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-800 text-xs text-slate-400">
              <span>
                {total} users · page {page} of {Math.ceil(total / perPage)}
              </span>
              <span className="flex gap-2">
                <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 rounded bg-slate-800 text-slate-100 disabled:opacity-40">
                  Previous
                </button>
                <button type="button" disabled={page * perPage >= total} onClick={() => setPage(page + 1)} className="px-3 py-1.5 rounded bg-slate-800 text-slate-100 disabled:opacity-40">
                  Next
                </button>
              </span>
            </div>
          )}
        </div>
      )}

      {showInvite && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="invite-title" className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 id="invite-title" className="text-lg font-bold text-slate-100">Invite a user</h2>
              <button type="button" onClick={() => setShowInvite(false)} className="text-slate-400 hover:text-slate-50" aria-label="Close">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            {inviteResult ? (
              <div role="status" className="space-y-3 text-sm text-slate-200">
                {inviteResult.emailed ? (
                  <p>Invitation sent to <strong>{inviteResult.email}</strong>. The link works for 7 days.</p>
                ) : (
                  <>
                    <p>Email isn't set up on this site, so nothing was sent. Share this link with <strong>{inviteResult.email}</strong> (valid for 7 days):</p>
                    <input readOnly aria-label="Invitation link" value={inviteResult.link ?? ''} onFocus={(e) => e.currentTarget.select()} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono text-xs" />
                  </>
                )}
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setInviteResult(null)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">Invite another</button>
                  <button type="button" onClick={() => setShowInvite(false)} className="px-4 py-2 rounded text-sm font-semibold" style={brandStyle(settings.adminColor)}>Done</button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleInvite(e)} className="space-y-4">
                <p className="text-sm text-slate-300">They get an email with a link to choose their own password.</p>
                <div>
                  <label htmlFor="invite-email" className="block text-xs font-medium text-slate-300 mb-1">Email</label>
                  <input id="invite-email" type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
                </div>
                <div>
                  <label htmlFor="invite-name" className="block text-xs font-medium text-slate-300 mb-1">Name (optional)</label>
                  <input id="invite-name" type="text" value={inviteName} onChange={(e) => setInviteName(e.target.value)} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
                </div>
                <div>
                  <label htmlFor="invite-role" className="block text-xs font-medium text-slate-300 mb-1">Role</label>
                  <select id="invite-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm">
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowInvite(false)} className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800">Cancel</button>
                  <button type="submit" disabled={inviting} className="px-4 py-2 rounded text-sm font-semibold disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                    {inviting ? 'Sending...' : 'Send invitation'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-slate-100">Create New User</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="text-slate-400 hover:text-slate-50"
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
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="users-role" className="block text-xs font-medium text-slate-300 mb-1">Role</label>
                <select id="users-role"
                  value={roleId}
                  onChange={(e) => setRoleId(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
                  className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.adminColor)}
                >
                  {creating ? 'Creating...' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <RolesSection
        roles={roles}
        currentUser={currentUser}
        settings={settings}
        onChanged={loadData}
      />
    </div>
  );
}
