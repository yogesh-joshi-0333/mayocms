import { PasswordInput } from '../components/PasswordInput';
import { counted, brandStyle, plainErrorMessage } from '../ui';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, Loader2, LockOpen, Mail, Pencil, Plus, Trash2, UserCog, Users, X, Upload, ShieldAlert } from 'lucide-react';
import { RolesSection } from '../components/RolesSection';
import { confirmDialog, formDialog } from '../components/Dialog';
import type { AdminUser, ManagedUser, RoleOption, SiteBrandingSettings } from '../types';
import { searchParamFromUrl } from '../command-palette';
import { PageSizeSelect, SortableHeader, nextSort, type AdminPageSize, type SortDirection } from '../components/AdminList';
import { BusyButton } from '../components/BusyButton';
import { FieldError, fieldErrorsFrom, focusFirstFieldError, invalidProps, withoutFieldError, type FieldErrors } from '../components/FieldError';
import { LoadErrorState } from '../components/EmptyState';
import { ModalKeys } from '../components/ModalKeys';
import { adminDate } from '../admin-dates';

/** The address query of the user list. `sort` is "column:direction". */
export function usersListQuery(q: { page: number; perPage: number; search: string; role: string; sort: string }): URLSearchParams {
  const [sort = 'created', order = 'asc'] = q.sort.split(':');
  const params = new URLSearchParams({ page: String(q.page), perPage: String(q.perPage), sort, order });
  if (q.search.trim()) params.set('search', q.search.trim());
  if (q.role) params.set('role', q.role);
  return params;
}

interface UsersViewProps {
  currentUser: AdminUser;
  settings: SiteBrandingSettings;
}

/** What happened to one line of a people import. */
export function importRowText(row: { status: string; username?: string; message?: string; inviteLink?: string }): string {
  const as = row.username ? ` as @${row.username}` : '';
  if (row.status === 'would-create') return `will be invited${as}`;
  if (row.status === 'created') return row.inviteLink ? `added${as}, but no email was sent. Share this link:` : `invited${as}`;
  return `${row.status === 'skipped' ? 'skipped' : 'not added'}: ${row.message ?? 'no reason given'}`;
}

/** "Two-factor on · 1 passkey · 2 sessions": only what the person has. */
export function signInSummary(u: { twoFactorEnabled?: boolean; passkeyCount?: number; appPasswordCount?: number; sessionCount?: number }): string {
  const count = (n: number | undefined, word: string) => (n ? [`${n} ${word}${n === 1 ? '' : 's'}`] : []);
  return [
    u.twoFactorEnabled ? 'Two-factor on' : 'Two-factor off',
    ...count(u.passkeyCount, 'passkey'),
    ...count(u.appPasswordCount, 'app password'),
    ...count(u.sessionCount, 'session'),
  ].join(' · ');
}

/** Server field name -> the create/invite box that shows its refusal. */
const CREATE_FIELD_IDS: Record<string, string> = {
  username: 'users-username', displayName: 'users-display-name', email: 'users-email', password: 'users-password', roleId: 'users-role',
};
const INVITE_FIELD_IDS: Record<string, string> = { email: 'invite-email', displayName: 'invite-name', roleId: 'invite-role' };

export function UsersView({ currentUser, settings }: UsersViewProps) {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState<AdminPageSize>(50);
  // A command palette link lands here with ?search=<username>.
  const [search, setSearch] = useState(() => searchParamFromUrl(window.location.search));
  const [roleFilter, setRoleFilter] = useState('');
  const [sort, setSort] = useState('created:asc');
  const [sortField, sortDirection] = sort.split(':') as [string, SortDirection];
  const sortState = { field: sortField, direction: sortDirection };
  const sortByHeader = (field: string) => {
    const next = nextSort(sortState, field, { field: 'created', direction: 'asc' });
    setSort(`${next.field}:${next.direction}`);
    setPage(1);
  };
  // While someone types a search, an older answer can arrive last; only the newest one is shown.
  const latestRequest = useRef(0);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The list itself could not be loaded: then an empty list would be a lie. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkRole, setBulkRole] = useState('author');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [stats, setStats] = useState<{ total: number; byStatus: Record<string, number>; twoFactor: { enabled: number; activeUsers: number } } | null>(null);

  // Create form state
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState('editor');
  const [creating, setCreating] = useState(false);
  const [createFieldErrors, setCreateFieldErrors] = useState<FieldErrors>({});

  // Invite
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState('author');
  const [inviting, setInviting] = useState(false);
  const [inviteFieldErrors, setInviteFieldErrors] = useState<FieldErrors>({});
  const [inviteResult, setInviteResult] = useState<{ email: string; emailed: boolean; link?: string } | null>(null);

  // Bulk import: one person per line, "email" or "email, name" or "email, name, role-id".
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [importRole, setImportRole] = useState('subscriber');
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    dryRun: boolean;
    created: number;
    skipped: number;
    errors: number;
    rows: { email: string; status: string; code?: string; message?: string; username?: string; inviteLink?: string }[];
  } | null>(null);

  // Application Passwords state


  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const request = ++latestRequest.current;
    try {
      const [usersRes, rolesRes, statsRes] = await Promise.all([
        fetch(`/api/v1/users?${usersListQuery({ page, perPage, search, role: roleFilter, sort })}`),
        fetch('/api/v1/users/roles'),
        fetch('/api/v1/users/stats'),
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
      setLoadFailed(false);
      setTotal(usersJson.data.total);
      // Deleting the last user of the last page leaves it empty: go back one.
      if (usersJson.data.items.length === 0 && page > 1) setPage(page - 1);
      setRoles(rolesJson.data.items);
      const statsJson = (await statsRes.json().catch(() => null)) as { success: boolean; data?: typeof stats } | null;
      if (statsRes.ok && statsJson?.success && statsJson.data) setStats(statsJson.data);
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to load user directory.'));
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [page, perPage, search, roleFilter, sort]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setCreateFieldErrors({});
    try {
      const res = await fetch('/api/v1/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, displayName, password, roleId }),
      });
      const json = (await res.json()) as {
        success: boolean;
        error?: { message: string; details?: unknown };
      };
      if (!res.ok || !json.success) {
        // Beside the field, not only at the top: the server names the field.
        const fields = fieldErrorsFrom(json.error);
        setCreateFieldErrors(fields);
        focusFirstFieldError(fields, (f) => CREATE_FIELD_IDS[f]);
        throw new Error(json.error?.message ?? 'Failed to create user.');
      }
      setShowModal(false);
      setUsername('');
      setEmail('');
      setDisplayName('');
      setPassword('');
      await loadData();
    } catch (err) {
      setError(plainErrorMessage(err, 'Error creating user.'));
    } finally {
      setCreating(false);
    }
  };

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setInviting(true);
    setError(null);
    setInviteFieldErrors({});
    try {
      const res = await fetch('/api/v1/users/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail, displayName: inviteName || undefined, roleId: inviteRole }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { emailed: boolean; inviteLink?: string };
        error?: { message: string; details?: unknown };
      };
      if (!res.ok || !json.success || !json.data) {
        const fields = fieldErrorsFrom(json.error);
        setInviteFieldErrors(fields);
        focusFirstFieldError(fields, (f) => INVITE_FIELD_IDS[f]);
        throw new Error(json.error?.message ?? 'Failed to send the invitation.');
      }
      setInviteResult({ email: inviteEmail, emailed: json.data.emailed, link: json.data.inviteLink });
      setInviteEmail('');
      setInviteName('');
      await loadData();
    } catch (err) {
      setError(plainErrorMessage(err, 'Error sending the invitation.'));
    } finally {
      setInviting(false);
    }
  };

  const handleImport = async (dryRun: boolean) => {
    const rows = importText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [email, displayName, roleId] = line.split(',').map((part) => part.trim());
        return { email, ...(displayName ? { displayName } : {}), roleId: roleId || importRole };
      });
    if (rows.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/users/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ users: rows, dryRun }),
      });
      const json = (await res.json()) as { success: boolean; data?: typeof importResult; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Import failed.');
      setImportResult(json.data);
      if (!dryRun) await loadData();
    } catch (err) {
      setError(plainErrorMessage(err, 'Error importing users.'));
    } finally {
      setImporting(false);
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
      setError(plainErrorMessage(err, 'Failed to update role.'));
      await loadData();
    }
  };

  /** Pending accounts: send a fresh invitation link (the old one stops working). */
  const handleResendInvite = async (u: ManagedUser) => {
    try {
      const res = await fetch(`/api/v1/users/${u.id}/resend-invite`, { method: 'POST' });
      const json = (await res.json()) as { success: boolean; data?: { emailed: boolean; inviteLink?: string }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Failed to send the invitation again.');
      setError(null);
      if (json.data.emailed) {
        setNotice(`Invitation sent again to ${u.email}. The link works for 7 days.`);
      } else {
        setInviteResult({ email: u.email, emailed: false, link: json.data.inviteLink });
        setShowInvite(true);
      }
    } catch (err) {
      setError(plainErrorMessage(err, 'Failed to send the invitation again.'));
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
                ...(u.status === 'pending' ? [{ value: 'pending', label: u.selfSignUp ? 'Waiting for the email to be confirmed' : 'Waiting for the invitation to be accepted' }] : []),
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
      setError(plainErrorMessage(err, 'Could not save this user.'));
    }
  };

  /** Clears sign-in throttling for a locked-out person (no server access needed). */
  const handleUnlock = async (u: ManagedUser) => {
    const sure = await confirmDialog({
      title: `Unlock sign-in for ${u.displayName || u.username}?`,
      message: 'Too many wrong passwords or two-factor codes paused their sign-in. Unlocking lets them try again straight away; their password does not change.',
      confirmText: 'Unlock sign-in',
    });
    if (!sure) return;
    try {
      const res = await fetch(`/api/v1/users/${u.id}/unlock`, { method: 'POST' });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not unlock this account.');
      setError(null);
      setNotice(`${u.displayName || u.username} can sign in again.`);
      await loadData();
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not unlock this account.'));
    }
  };


  const handleResendInvites = async (targets: ManagedUser[]) => {
    if (targets.length === 0) return;
    const sure = await confirmDialog({ title: `Send ${targets.length === 1 ? 'the invitation' : `${targets.length} invitations`} again?`, message: 'Each person gets a fresh 7-day link and the old link stops working.', confirmText: 'Send again' });
    if (!sure) return;
    try {
      const res = await fetch('/api/v1/users/bulk-resend-invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: targets.map((u) => u.id) }) });
      const json = (await res.json()) as { data?: { resent: number; results: { inviteLink?: string }[] }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not send the invitations again.');
      const links = json.data.results.map((r) => r.inviteLink).filter(Boolean);
      setNotice(links.length > 0 ? `Email is not set up. Share these links: ${links.join(' ')}` : `Sent ${json.data.resent} invitation${json.data.resent === 1 ? '' : 's'} again.`);
      await loadData();
    } catch (err) { setError(plainErrorMessage(err, 'Could not send the invitations again.')); }
  };

  /** Lost authenticator / stolen sign-in help for another account. */
  const handleSecurity = async (u: ManagedUser) => {
    const values = await formDialog({
      title: `Sign-in help for ${u.displayName || u.username}`,
      message: 'Use this when they lost their authenticator or a sign-in may be stolen. They are emailed about a two-factor reset.',
      fields: [{ name: 'action', label: 'What should happen?', required: true, defaultValue: 'reset-two-factor', options: [
        { value: 'reset-two-factor', label: 'Turn off two-factor (lost authenticator) and sign them out everywhere' },
        { value: 'sessions', label: 'Sign them out everywhere' },
        { value: 'applicationPasswords', label: 'End all application passwords' },
        { value: 'passkeys', label: 'Remove all passkeys' },
        { value: 'all', label: 'End sessions, application passwords and passkeys' },
      ] }],
      confirmText: 'Continue',
    });
    if (!values?.action) return;
    if (!(await confirmDialog({ title: 'Are you sure?', message: 'This takes effect at once and cannot be undone.', confirmText: 'Yes, do it', danger: true }))) return;
    try {
      const res = values.action === 'reset-two-factor'
        ? await fetch(`/api/v1/users/${u.id}/reset-two-factor`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        : await fetch(`/api/v1/users/${u.id}/revoke-credentials`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values.action === 'all' ? { sessions: true, applicationPasswords: true, passkeys: true } : { [values.action]: true }) });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not do that.');
      setNotice(`Done for ${u.displayName || u.username}.`);
      await loadData();
    } catch (err) { setError(plainErrorMessage(err, 'Could not do that.')); }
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
          message: `This user has ${counted(owned?.posts ?? 0, 'post')} and ${counted(owned?.media ?? 0, 'media file')}. Nothing is deleted: choose the new owner.`,
          fields: [{ name: 'owner', label: 'New owner', required: true, options: users.filter((u) => u.id !== userId && u.status === 'active').map((u) => ({ value: u.id, label: u.displayName || u.username })) }],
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
      setError(plainErrorMessage(err, 'Failed to delete user.'));
    }
  };


  const handleBulk = async (action: 'suspend' | 'activate' | 'set-role') => {
    if (selected.length === 0) return;
    const roleName = roles.find((r) => r.id === bulkRole)?.name ?? bulkRole;
    const sure = await confirmDialog({
      title:
        action === 'suspend'
          ? `Switch off ${selected.length} account${selected.length === 1 ? '' : 's'}?`
          : action === 'activate'
            ? `Switch on ${selected.length} account${selected.length === 1 ? '' : 's'}?`
            : `Make ${selected.length} account${selected.length === 1 ? '' : 's'} ${roleName}?`,
      message:
        action === 'suspend'
          ? 'They are signed out at once and cannot sign in until switched back on. Your own account is never changed.'
          : 'Your own account is never changed by a bulk action.',
      confirmText: action === 'suspend' ? 'Switch off' : action === 'activate' ? 'Switch on' : `Make ${roleName}`,
      danger: action === 'suspend',
    });
    if (!sure) return;
    setBulkBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/users/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selected, action, ...(action === 'set-role' ? { roleId: bulkRole } : {}) }),
      });
      const json = (await res.json()) as {
        success: boolean;
        data?: { updated: number; skipped: number; errors: number };
        error?: { message?: string };
      };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Bulk action failed.');
      setNotice(
        `Done: ${json.data.updated} changed` +
          (json.data.skipped ? `, ${json.data.skipped} skipped` : '') +
          (json.data.errors ? `, ${json.data.errors} could not be changed` : '') +
          '.'
      );
      setSelected([]);
      await loadData();
    } catch (err) {
      setError(plainErrorMessage(err, 'Bulk action failed.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleApprove = async (u: ManagedUser) => {
    const sure = await confirmDialog({
      title: `Approve ${u.displayName || u.username}?`,
      message: `They can sign in straight away. ${u.email} has not been confirmed, so approve only people you know.`,
      confirmText: 'Approve',
    });
    if (!sure) return;
    try {
      const res = await fetch(`/api/v1/users/${u.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'active' }) });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'Could not approve this account.');
      setError(null);
      setNotice(`${u.displayName || u.username} can sign in now.`);
      await loadData();
    } catch (err) { setError(plainErrorMessage(err, 'Could not approve this account.')); }
  };

  const handleSignInHelp = async (u: ManagedUser, kind: 'cancel-invite' | 'send-password-reset') => {
    const sure = await confirmDialog({
      title: kind === 'cancel-invite' ? `Cancel the invitation for ${u.email}?` : `Email a password-reset link to ${u.email}?`,
      message: kind === 'cancel-invite' ? 'Their invitation link stops working. The account stays, and you can invite them again later.' : 'They get a link that works for 1 hour to choose a new password. Their current password keeps working until they use it.',
      confirmText: kind === 'cancel-invite' ? 'Cancel invitation' : 'Send reset link',
      danger: kind === 'cancel-invite',
    });
    if (!sure) return;
    try {
      const res = await fetch(`/api/v1/users/${u.id}/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const json = (await res.json()) as { success: boolean; data?: { emailed?: boolean }; error?: { message?: string } };
      if (!res.ok || !json.success) throw new Error(json.error?.message ?? 'That did not work.');
      setError(null);
      setNotice(kind === 'cancel-invite' ? `Invitation for ${u.email} cancelled.` : json.data?.emailed ? `Password-reset link emailed to ${u.email}.` : 'Nothing was sent, because email is not set up on this site. Set it up under Settings → Email, or give them a new password with the edit button in their row.');
      await loadData();
    } catch (err) { setError(plainErrorMessage(err, 'That did not work.')); }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Users className="w-6 h-6" aria-hidden="true" /> Users & Roles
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
        <a
          href="/api/v1/users/export"
          download="users.csv"
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 shrink-0"
          title="Download the user list as a CSV file (no passwords or secrets)"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> Export users
        </a>
        <button
          type="button"
          onClick={() => {
            setImportResult(null);
            setShowImport(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 shrink-0"
        >
          <Upload className="w-4 h-4" aria-hidden="true" /> Import users
        </button>
        </div>
      </div>

      {stats && (
        <p className="text-sm text-slate-300" role="status">
          {stats.total} account{stats.total === 1 ? '' : 's'} · {stats.byStatus.active ?? 0} active ·{' '}
          {stats.byStatus.pending ?? 0} pending · {stats.byStatus.suspended ?? 0} suspended · two-factor on{' '}
          {stats.twoFactor.enabled} of {stats.twoFactor.activeUsers} active
        </p>
      )}

      {notice && !error && (
        <div role="status" className="p-3.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-sm">
          {notice}
        </div>
      )}

      {error && !(loadFailed && users.length === 0) && (
        <div role="alert" className="p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="flex flex-col sm:flex-row gap-3">
      <div className="flex flex-wrap gap-2">
      <div className="flex flex-wrap items-center gap-2">
      <input
        type="search"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(1);
        }}
        aria-label="Search users"
        placeholder="Search by name, username or email"
        className="w-full sm:w-96 px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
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
      </div>


      {selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 p-3 rounded border border-slate-700 bg-slate-900 text-sm text-slate-200">
          <span>{selected.length} selected</span>
          <button type="button" disabled={bulkBusy} onClick={() => void handleBulk('activate')} className="px-3 py-1.5 rounded bg-slate-800 text-slate-100 disabled:opacity-50">
            Switch on
          </button>
          <button type="button" disabled={bulkBusy} onClick={() => void handleBulk('suspend')} className="px-3 py-1.5 rounded bg-slate-800 text-red-300 disabled:opacity-50">
            Switch off
          </button>
          <label className="flex items-center gap-1.5 text-xs text-slate-400">
            Role
            <select aria-label="Bulk role" value={bulkRole} onChange={(e) => setBulkRole(e.target.value)} className="px-2 py-1.5 rounded bg-slate-950 border border-slate-700 text-slate-100 text-xs">
              {roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <button type="button" disabled={bulkBusy} onClick={() => void handleBulk('set-role')} className="px-3 py-1.5 rounded bg-slate-800 text-slate-100 disabled:opacity-50">
            Set role
          </button>
          <button type="button" disabled={bulkBusy} onClick={() => setSelected([])} className="px-3 py-1.5 rounded text-slate-400 hover:text-slate-100">
            Clear
          </button>
        </div>
      )}
      {users.some((u) => u.status === 'pending' && !u.selfSignUp) && (
        <BusyButton type="button" onClick={() => handleResendInvites(users.filter((u) => u.status === 'pending' && !u.selfSignUp))} className="px-3 py-2 rounded bg-slate-800 text-slate-100 text-sm">
          Send pending invitations again
        </BusyButton>
      )}
      </div>

      {loading && users.length === 0 ? (
        <div className="flex items-center justify-center py-12 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading users...
        </div>
      ) : loadFailed && users.length === 0 ? (
        <LoadErrorState what="users" detail={error} onRetry={() => void loadData()} />
      ) : (
        <div className="rounded-3xl glass overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-800 text-xs text-slate-400 bg-slate-900">
              <tr>
                <th className="px-5 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Select all users on this page"
                    checked={users.some((u) => u.id !== currentUser.id) && users.filter((u) => u.id !== currentUser.id).every((u) => selected.includes(u.id))}
                    onChange={(e) =>
                      setSelected(e.target.checked ? users.filter((u) => u.id !== currentUser.id).map((u) => u.id) : [])
                    }
                  />
                </th>
                <SortableHeader field="name" label="User" sort={sortState} onSort={sortByHeader} className="!px-5" />
                <SortableHeader field="email" label="Email" sort={sortState} onSort={sortByHeader} className="!px-5" />
                <SortableHeader field="role" label="Role" sort={sortState} onSort={sortByHeader} className="!px-5" />
                <SortableHeader field="status" label="Status" sort={sortState} onSort={sortByHeader} className="!px-5" />
                <th className="px-5 py-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-800/30">
                  <td className="px-5 py-3.5">
                    <input
                      type="checkbox"
                      aria-label={`Select ${u.username}`}
                      disabled={u.id === currentUser.id}
                      checked={selected.includes(u.id)}
                      onChange={(e) =>
                        setSelected((prev) => (e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)))
                      }
                    />
                  </td>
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
                  <td className="px-5 py-3.5 min-w-60">
                    <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${u.status === 'active' ? 'bg-emerald-500/10 text-emerald-400' : u.status === 'pending' ? 'bg-amber-500/10 text-amber-400' : 'bg-red-500/10 text-red-400'}`}>
                      {u.status === 'active' ? 'Active' : u.status === 'pending' ? (u.selfSignUp ? 'Email not confirmed' : 'Invitation waiting') : 'Switched off'}
                    </span>
                    {u.signInPaused && (
                      <span className="ml-1.5 inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-amber-500/10 text-amber-400">Sign-in paused</span>
                    )}
                    {u.status === 'pending' && (
                      <span className="block text-xs text-slate-400 mt-1">{u.pendingLinkExpiresAt ? `Link works until ${adminDate(u.pendingLinkExpiresAt)}` : 'No working link'}</span>
                    )}
                    <p className="text-xs text-slate-400 mt-1">
                      {signInSummary(u)}
                    </p>
                  </td>
                  <td className="px-5 py-3.5 text-right whitespace-nowrap">
                    {u.status === 'pending' && u.selfSignUp && (
                      <BusyButton type="button" onClick={() => handleApprove(u)} aria-label={`Approve ${u.username}`} className="px-2 py-1 rounded text-xs text-slate-300 hover:bg-slate-700/40">Approve</BusyButton>
                    )}
                    {u.status === 'pending' && !u.selfSignUp && (
                      <BusyButton
                        type="button"
                        onClick={() => handleResendInvite(u)}
                        className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/40 transition"
                        aria-label={`Send the invitation again to ${u.username}`}
                        title="Send the invitation again"
                      >
                        <Mail className="w-4 h-4" />
                      </BusyButton>
                    )}
                    <BusyButton
                      type="button"
                      onClick={() => handleEdit(u)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/40 transition"
                      aria-label={`Edit ${u.username}`}
                      title="Edit name, switch off, or set a new password"
                    >
                      <Pencil className="w-4 h-4" />
                    </BusyButton>
                    {u.signInPaused && <BusyButton
                      type="button"
                      onClick={() => handleUnlock(u)}
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700/40 transition"
                      aria-label={`Unlock sign-in for ${u.username}`}
                      title="Unlock sign-in (clear too-many-wrong-passwords pause)"
                    >
                      <LockOpen className="w-4 h-4" />
                    </BusyButton>}
                    {u.id !== currentUser.id && (
                      <BusyButton type="button" onClick={() => handleSecurity(u)} className="p-1.5 rounded text-slate-400 hover:text-amber-300 hover:bg-slate-700/40 transition" aria-label={`Sign-in help for ${u.username}`} title="Lost authenticator or stolen sign-in help">
                        <ShieldAlert className="w-4 h-4" />
                      </BusyButton>
                    )}
                    {u.status === 'pending' && !u.selfSignUp && (
                      <BusyButton type="button" onClick={() => handleSignInHelp(u, 'cancel-invite')} className="px-2 py-1 rounded text-xs text-slate-300 hover:bg-slate-700/40">Cancel invitation</BusyButton>
                    )}
                    {u.status === 'active' && u.id !== currentUser.id && (
                      <BusyButton type="button" onClick={() => handleSignInHelp(u, 'send-password-reset')} className="px-2 py-1 rounded text-xs text-slate-300 hover:bg-slate-700/40">Send reset link</BusyButton>
                    )}
                    {u.id !== currentUser.id && (
                      <BusyButton
                        type="button"
                        onClick={() => handleDelete(u.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition"
                        aria-label={`Delete ${u.username}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </BusyButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users.length === 0 && (
            <p className="px-5 py-8 text-center text-sm text-slate-400">
              {search || roleFilter ? 'No user matches this search and role.' : 'No users yet.'}
            </p>
          )}
          {total > perPage && (
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-800 text-xs text-slate-400">
              <span>
                {counted(total, 'user')} · page {page} of {Math.ceil(total / perPage)}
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


      {showImport && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="import-title" className="max-w-lg w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <ModalKeys onClose={() => setShowImport(false)} error={error} />
            <div className="flex items-center justify-between mb-4">
              <h2 id="import-title" className="text-lg font-bold text-slate-100">Import users</h2>
              <button type="button" onClick={() => setShowImport(false)} className="text-slate-400 hover:text-slate-50" aria-label="Close">
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <p className="text-xs text-slate-400 mb-3">
              One person per line: <code>email</code>, <code>email, name</code> or <code>email, name, role-id</code> (at most 100).
              Each person is invited and chooses their own password; existing accounts are skipped, never changed.
              Check first to see what would happen without inviting anyone.
            </p>
            <label htmlFor="import-role" className="block text-xs font-medium text-slate-300 mb-1">Role when a line has none</label>
            <select id="import-role" value={importRole} onChange={(e) => setImportRole(e.target.value)} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm mb-3">
              {roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
            <label htmlFor="import-rows" className="block text-xs font-medium text-slate-300 mb-1">People to import</label>
            <textarea
              id="import-rows"
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              rows={8}
              placeholder={'ada@example.com, Ada Lovelace, author\ngrace@example.com'}
              className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm font-mono"
            />
            {importResult && (
              <div role="status" className="mt-3 space-y-2 text-sm text-slate-200">
                <p>
                  {importResult.dryRun ? 'Check only — nobody was invited. ' : ''}
                  {importResult.created} {importResult.dryRun ? 'would be invited' : 'added'}, {importResult.skipped} skipped, {importResult.errors} with errors.
                </p>
                <ul className="space-y-1 text-xs max-h-48 overflow-y-auto">
                  {importResult.rows.map((row, i) => (
                    <li key={`${row.email}-${i}`} className="text-slate-300">
                      {row.email || '(no email)'} — {importRowText(row)}
                      {row.inviteLink ? (
                        <input readOnly aria-label={`Invitation link for ${row.email}`} value={row.inviteLink} onFocus={(e) => e.currentTarget.select()} className="mt-1 w-full px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100 font-mono text-xs" />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" disabled={importing || !importText.trim()} onClick={() => void handleImport(true)} className="px-4 py-2 rounded-full text-sm font-semibold text-slate-100 bg-slate-800 disabled:opacity-50">
                Check first
              </button>
              <button type="button" disabled={importing || !importText.trim()} onClick={() => void handleImport(false)} className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(settings.adminColor)}>
                {importing ? 'Working…' : 'Import and invite'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showInvite && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="invite-title" className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <ModalKeys onClose={() => setShowInvite(false)} error={error} />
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
                  <input id="invite-email" type="email" autoComplete="email" required value={inviteEmail} {...invalidProps(inviteFieldErrors, 'email', 'invite-email')} onChange={(e) => { setInviteEmail(e.target.value); setInviteFieldErrors((p) => withoutFieldError(p, 'email')); }} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
                  <FieldError id="invite-email" errors={inviteFieldErrors} field="email" />
                </div>
                <div>
                  <label htmlFor="invite-name" className="block text-xs font-medium text-slate-300 mb-1">Name (optional)</label>
                  <input id="invite-name" type="text" autoComplete="name" value={inviteName} {...invalidProps(inviteFieldErrors, 'displayName', 'invite-name')} onChange={(e) => { setInviteName(e.target.value); setInviteFieldErrors((p) => withoutFieldError(p, 'displayName')); }} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
                  <FieldError id="invite-name" errors={inviteFieldErrors} field="displayName" />
                </div>
                <div>
                  <label htmlFor="invite-role" className="block text-xs font-medium text-slate-300 mb-1">Role</label>
                  <select id="invite-role" value={inviteRole} {...invalidProps(inviteFieldErrors, 'roleId', 'invite-role')} onChange={(e) => { setInviteRole(e.target.value); setInviteFieldErrors((p) => withoutFieldError(p, 'roleId')); }} className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm">
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                  <FieldError id="invite-role" errors={inviteFieldErrors} field="roleId" />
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
        <div className="fixed inset-0 !m-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="create-user-title" className="max-w-md w-full max-h-full overflow-y-auto rounded-3xl glass-strong p-6 shadow-2xl">
            <ModalKeys onClose={() => setShowModal(false)} error={error} />
            <div className="flex items-center justify-between mb-4">
              <h2 id="create-user-title" className="text-lg font-bold text-slate-100">Create New User</h2>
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
                <input id="users-username" {...invalidProps(createFieldErrors, 'username', 'users-username')}
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => { setUsername(e.target.value); setCreateFieldErrors((p) => withoutFieldError(p, 'username')); }}
                  placeholder="jdoe"
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <FieldError id="users-username" errors={createFieldErrors} field="username" />
              </div>

              <div>
                <label htmlFor="users-display-name" className="block text-xs font-medium text-slate-300 mb-1">Display Name</label>
                <input id="users-display-name" {...invalidProps(createFieldErrors, 'displayName', 'users-display-name')}
                  type="text"
                  autoComplete="name"
                  required
                  value={displayName}
                  onChange={(e) => { setDisplayName(e.target.value); setCreateFieldErrors((p) => withoutFieldError(p, 'displayName')); }}
                  placeholder="Jane Doe"
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <FieldError id="users-display-name" errors={createFieldErrors} field="displayName" />
              </div>

              <div>
                <label htmlFor="users-email" className="block text-xs font-medium text-slate-300 mb-1">Email</label>
                <input id="users-email" {...invalidProps(createFieldErrors, 'email', 'users-email')}
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setCreateFieldErrors((p) => withoutFieldError(p, 'email')); }}
                  placeholder="jane@example.com"
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <FieldError id="users-email" errors={createFieldErrors} field="email" />
              </div>

              <div>
                <label htmlFor="users-password" className="block text-xs font-medium text-slate-300 mb-1">Password</label>
                <PasswordInput id="users-password" {...invalidProps(createFieldErrors, 'password', 'users-password')}
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setCreateFieldErrors((p) => withoutFieldError(p, 'password')); }}
                  placeholder="Min 8 chars, A-z & 0-9"
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
                <FieldError id="users-password" errors={createFieldErrors} field="password" />
              </div>

              <div>
                <label htmlFor="users-role" className="block text-xs font-medium text-slate-300 mb-1">Role</label>
                <select id="users-role" {...invalidProps(createFieldErrors, 'roleId', 'users-role')}
                  value={roleId}
                  onChange={(e) => { setRoleId(e.target.value); setCreateFieldErrors((p) => withoutFieldError(p, 'roleId')); }}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
                <FieldError id="users-role" errors={createFieldErrors} field="roleId" />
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
