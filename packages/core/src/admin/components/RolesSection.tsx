import { useEffect, useState, type FormEvent, useRef, type ChangeEvent } from 'react';
import { confirmDialog, formDialog } from './Dialog';
import { Loader2, Pencil, Plus, Shield, Trash2, X, Copy, Upload } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import type { AdminUser, RoleOption, SiteBrandingSettings } from '../types';
import { BusyButton } from './BusyButton';

/** Permissions that are effectively server-level; shown under the checkbox. */
export const PERMISSION_WARNINGS: Record<string, string> = {
  'plugins:manage':
    'Powerful: can install plugins and activate themes. Grant it only to people you trust as much as a server administrator. Themes with server code (Astro) additionally need a Super Admin.',
};

export function PermissionWarning({ id }: { id: string }) {
  const text = PERMISSION_WARNINGS[id];
  if (!text) return null;
  return (
    <p role="note" className="ml-6 text-[11px] text-amber-400">
      {text}
    </p>
  );
}

export const PERMISSION_GROUPS: Array<{
  group: string;
  items: Array<{ id: string; label: string }>;
}> = [
  {
    group: 'Content',
    items: [
      { id: 'posts:read', label: 'Read posts & pages' },
      { id: 'posts:create', label: 'Create posts & pages' },
      { id: 'posts:update', label: 'Edit posts & pages' },
      { id: 'posts:delete', label: 'Delete posts & pages' },
      { id: 'posts:publish', label: 'Publish or unpublish content' },
      { id: 'posts:edit-others', label: "Edit everybody's posts & pages (not only their own)" },
      { id: 'terms:manage', label: 'Manage categories & tags' },
      { id: 'comments:moderate', label: 'Approve, edit & delete comments' },
      { id: 'forms:manage', label: 'Build forms & read form messages' },
    ],
  },
  {
    group: 'Media',
    items: [
      { id: 'media:read', label: 'Browse media library' },
      { id: 'media:upload', label: 'Upload & edit media' },
      { id: 'media:delete', label: 'Delete media' },
    ],
  },
  {
    group: 'Site & Extensions',
    items: [
      { id: 'schema:manage', label: 'Manage post types & fields' },
      { id: 'settings:manage', label: 'Manage site settings & backups' },
      { id: 'plugins:manage', label: 'Manage plugins & SSR themes' },
      { id: 'settings:server', label: 'Server settings (site address, email, storage, limits)' },
      { id: 'payments:manage', label: 'View orders & refund payments' },
    ],
  },
  {
    group: 'Users & Roles',
    items: [
      { id: 'users:manage', label: 'Manage users & roles (Super Admin only)' },
      { id: 'audit:read', label: 'Read the audit log' },
    ],
  },
];

const PERM_LABEL_MAP = new Map(
  PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label] as const))
);

/** `posts:read` → "Read posts & pages"; `model:plant:read` → "plant records: read". */
export function permissionLabel(id: string): string {
  return PERM_LABEL_MAP.get(id) ?? id.replace(/^model:([^:]+):(.+)$/, '$1 records: $2');
}

interface RolesSectionProps {
  roles: RoleOption[];
  currentUser: AdminUser;
  settings: SiteBrandingSettings;
  onChanged: () => Promise<void>;
}

export function RolesSection({ roles, currentUser, settings, onChanged }: RolesSectionProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleOption | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedPerms, setSelectedPerms] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Roles whose members must set up two-factor sign-in (mfa_required_roles).
  const [mfaRoles, setMfaRoles] = useState<string[]>([]);
  const [mfaSaved, setMfaSaved] = useState<string[] | null>(null);
  const [mfaSaving, setMfaSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void fetch('/api/v1/users/mfa-policy')
      .then((res) => res.json())
      .then((json: { success: boolean; data?: { requiredRoles: string[] } }) => {
        if (live && json.success && json.data) {
          setMfaRoles(json.data.requiredRoles);
          setMfaSaved(json.data.requiredRoles);
        }
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);

  const saveMfaPolicy = async () => {
    setMfaSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/users/mfa-policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requiredRoles: mfaRoles }),
      });
      const json = (await res.json()) as { success: boolean; data?: { requiredRoles: string[] }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Could not save the two-factor rule.');
      setMfaRoles(json.data.requiredRoles);
      setMfaSaved(json.data.requiredRoles);
    } catch (err) {
      setError(plainErrorMessage(err, 'Could not save the two-factor rule.'));
    } finally {
      setMfaSaving(false);
    }
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [importOverwrite, setImportOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);

  const isSuperAdmin = currentUser.role === 'super-admin';

  const canGrant = (permId: string): boolean => {
    if (isSuperAdmin) return true;
    // Keeping or removing an existing permission on an edited role is allowed; only adding new ones is restricted.
    if (editingRole?.permissions?.includes(permId)) return true;
    if (permId === 'users:manage') return false;
    return currentUser.permissions.includes(permId);
  };

  const openCreate = () => {
    setEditingRole(null);
    setName('');
    setDescription('');
    setSelectedPerms(['posts:read']);
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (role: RoleOption) => {
    setEditingRole(role);
    setName(role.name);
    setDescription(role.description ?? '');
    setSelectedPerms(role.permissions ?? []);
    setError(null);
    setModalOpen(true);
  };

  const togglePerm = (permId: string) => {
    setSelectedPerms((prev) =>
      prev.includes(permId) ? prev.filter((p) => p !== permId) : [...prev, permId]
    );
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const url = editingRole ? `/api/v1/users/roles/${editingRole.id}` : '/api/v1/users/roles';
      const method = editingRole ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, permissions: selectedPerms }),
      });
      const json = (await res.json()) as { success: boolean; error?: { message: string } };
      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Failed to save role.');
      }
      setModalOpen(false);
      await onChanged();
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to save role.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (role: RoleOption) => {
    const count = role.userCount ?? 0;
    let reassignTo = '';
    if (count > 0) {
      const values = await formDialog({
        title: `Delete the role "${role.name}"?`,
        message: `${count} ${count === 1 ? 'person has' : 'people have'} this role. Choose the role they move to, then this role is deleted.`,
        fields: [{ name: 'reassignTo', label: 'Move them to', required: true, options: roles.filter((r) => r.id !== role.id).map((r) => ({ value: r.id, label: r.name })) }],
        confirmText: 'Move and delete role',
      });
      if (!values?.reassignTo) return;
      reassignTo = values.reassignTo;
    } else if (!(await confirmDialog({ title: `Delete the role "${role.name}"?`, message: 'This cannot be undone.', confirmText: 'Delete role', danger: true }))) return;
    setError(null);
    const res = await fetch(`/api/v1/users/roles/${role.id}${reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : ''}`, { method: 'DELETE' });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to delete role.');
      return;
    }
    await onChanged();
  };


  const handleClone = async (role: RoleOption) => {
    const values = await formDialog({
      title: `Copy the role "${role.name}"?`,
      message: 'The copy gets the same permissions and no users. You can change it afterwards.',
      fields: [{ name: 'name', label: 'Name for the copy', defaultValue: `${role.name} copy`, required: true }],
      confirmText: 'Copy role',
    });
    if (!values?.name.trim()) return;
    setError(null);
    const res = await fetch(`/api/v1/users/roles/${role.id}/clone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: values.name.trim() }),
    });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to copy role.');
      return;
    }
    await onChanged();
  };

  /** Import roles from a roles export file: check first, confirm, then write. */
  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    setImporting(true);
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const rolesFromFile = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { roles?: unknown })?.roles)
          ? (parsed as { roles: unknown[] }).roles
          : Array.isArray((parsed as { data?: { roles?: unknown } })?.data?.roles)
            ? (parsed as { data: { roles: unknown[] } }).data.roles
            : null;
      if (!rolesFromFile) throw new Error('That file does not look like a roles export (no roles list in it).');
      const callImport = async (dryRun: boolean) => {
        const res = await fetch('/api/v1/users/roles/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roles: rolesFromFile, dryRun, overwrite: importOverwrite }),
        });
        const json = (await res.json()) as {
          success: boolean;
          data?: { created: string[]; updated: string[]; skipped: Array<{ id: string; reason: string }> };
          error?: { message: string };
        };
        if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'Import failed.');
        return json.data;
      };
      const plan = await callImport(true);
      const summary = `${plan.created.length} new, ${plan.updated.length} changed, ${plan.skipped.length} skipped (built-in or already here).`;
      if (plan.created.length + plan.updated.length === 0) {
        setNotice(`Nothing to import: ${summary}`);
        return;
      }
      const ok = await confirmDialog({
        title: 'Import these roles?',
        message: `${summary}${importOverwrite ? ' Existing custom roles in the file will be overwritten.' : ''} Built-in roles are never changed.`,
        confirmText: 'Import roles',
      });
      if (!ok) return;
      const done = await callImport(false);
      setNotice(`Imported: ${done.created.length} new, ${done.updated.length} changed, ${done.skipped.length} skipped.`);
      await onChanged();
    } catch (err) {
      setError(plainErrorMessage(err, 'Unable to import that file.'));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Shield className="w-4 h-4 text-blue-400" /> Roles & Permissions
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Create custom roles or adjust permissions for existing roles. Built-in roles cannot be deleted.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={importOverwrite}
              onChange={(e) => setImportOverwrite(e.target.checked)}
            />
            Overwrite existing custom roles on import
          </label>
          <input
            ref={importFileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Roles export file to import"
            onChange={(e) => void handleImportFile(e)}
          />
          <button
            type="button"
            onClick={() => importFileRef.current?.click()}
            disabled={importing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 disabled:opacity-50"
          >
            {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            Import roles
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded text-xs font-semibold text-white"
            style={brandStyle(settings.adminColor)}
          >
            <Plus className="w-3.5 h-3.5" /> New Role
          </button>
        </div>
      </div>

      {error && !modalOpen && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-xs" role="status">
          {notice}
        </div>
      )}

      <div className="divide-y divide-slate-800">
        {roles.map((role) => {
          const perms = role.permissions ?? [];
          const count = role.userCount ?? 0;
          return (
            <div key={role.id} className="py-3.5 flex items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-sm text-slate-100">{role.name}</span>
                  <span className="text-xs font-mono text-slate-400">({role.id})</span>
                  {role.isSystem && (
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[11px] font-medium">
                      Built-in
                    </span>
                  )}
                  <span className="text-xs text-slate-400">
                    {count} {count === 1 ? 'user' : 'users'}
                  </span>
                </div>
                {role.description && (
                  <p className="text-xs text-slate-400">{role.description}</p>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {perms.length === 0 ? (
                    <span className="text-xs text-slate-400">No permissions</span>
                  ) : (
                    perms.map((p) => (
                      <span
                        key={p}
                        className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 text-[11px]"
                      >
                        {PERM_LABEL_MAP.get(p) ?? p}
                      </span>
                    ))
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {role.id !== 'super-admin' && (
                  <BusyButton
                    type="button"
                    onClick={() => handleClone(role)}
                    aria-label={`Copy role ${role.name}`}
                    title="Copy this role"
                    className="p-1.5 rounded text-slate-300 hover:text-slate-100 hover:bg-slate-800"
                  >
                    <Copy className="w-4 h-4" />
                  </BusyButton>
                )}
                {role.id !== 'super-admin' && (
                  <button
                    type="button"
                    onClick={() => openEdit(role)}
                    aria-label={`Edit role ${role.name}`}
                    className="p-1.5 rounded text-slate-300 hover:text-slate-100 hover:bg-slate-800"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
                {!role.isSystem && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(role)}
                    title={count > 0 ? 'Move its users to another role and delete it' : 'Delete role'}
                    aria-label={`Delete role ${role.name}`}
                    className="p-1.5 rounded text-red-400 hover:bg-red-500/10 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-slate-800 pt-4 space-y-2">
        <p className="text-sm font-medium text-slate-200">Two-factor sign-in required for</p>
        <p className="text-xs text-slate-400">
          People in a ticked role must set up two-factor sign-in under My account before they can use the admin.
          They are not locked out: signing in still works, and only the set-up screens open until it is done.
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {roles.map((role) => (
            <label key={role.id} className="flex min-h-6 items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={mfaRoles.includes(role.id)}
                onChange={() => setMfaRoles((prev) => (prev.includes(role.id) ? prev.filter((r) => r !== role.id) : [...prev, role.id]))}
              />
              <span>{role.name}</span>
            </label>
          ))}
        </div>
        {mfaSaved !== null && JSON.stringify([...mfaRoles].sort()) !== JSON.stringify([...mfaSaved].sort()) && (
          <button
            type="button"
            disabled={mfaSaving}
            onClick={() => void saveMfaPolicy()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded text-xs font-semibold text-white disabled:opacity-50"
            style={brandStyle(settings.adminColor)}
          >
            {mfaSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Save two-factor rule
          </button>
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 !m-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
          <div className="max-w-lg w-full rounded-3xl glass-strong p-6 space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <h3 className="text-lg font-bold text-slate-100">
                {editingRole ? `Edit Role: ${editingRole.name}` : 'Create Custom Role'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close role editor"
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {error && (
              <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
                {error}
              </div>
            )}

            <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
              <div>
                <label htmlFor="role-name" className="block text-sm font-medium text-slate-200 mb-1">
                  Role Name
                </label>
                <input
                  id="role-name"
                  type="text"
                  required
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div>
                <label htmlFor="role-description" className="block text-sm font-medium text-slate-200 mb-1">
                  Description
                </label>
                <input
                  id="role-description"
                  type="text"
                  maxLength={200}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
                />
              </div>

              <div className="space-y-3">
                <p className="text-sm font-medium text-slate-200">Permissions</p>
                {PERMISSION_GROUPS.map((grp) => (
                  <div key={grp.group} className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
                    <p className="text-xs font-semibold text-slate-300">{grp.group}</p>
                    <div className="grid grid-cols-1 gap-1.5">
                      {grp.items.map((item) => {
                        const allowed = canGrant(item.id);
                        const checked = selectedPerms.includes(item.id);
                        return (
                          <div key={item.id} className="space-y-1">
                            <label
                              className={`flex items-center gap-2 text-xs ${
                                allowed ? 'text-slate-200 cursor-pointer' : 'text-slate-500 cursor-not-allowed'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!allowed}
                                onChange={() => togglePerm(item.id)}
                              />
                              <span>{item.label}</span>
                            </label>
                            <PermissionWarning id={item.id} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
                  style={brandStyle(settings.adminColor)}
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {editingRole ? 'Save Changes' : 'Create Role'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
