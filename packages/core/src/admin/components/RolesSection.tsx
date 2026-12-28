import { useState, type FormEvent } from 'react';
import { confirmDialog } from './Dialog';
import { Loader2, Pencil, Plus, Shield, Trash2, X } from 'lucide-react';
import { brandStyle } from '../ui';
import type { AdminUser, RoleOption, SiteBrandingSettings } from '../types';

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
      setError(err instanceof Error ? err.message : 'Unable to save role.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (role: RoleOption) => {
    if (!(await confirmDialog({ title: `Delete the role "${role.name}"?`, message: 'This cannot be undone.', confirmText: 'Delete role', danger: true }))) return;
    setError(null);
    const res = await fetch(`/api/v1/users/roles/${role.id}`, { method: 'DELETE' });
    const json = (await res.json()) as { success: boolean; error?: { message: string } };
    if (!res.ok || !json.success) {
      setError(json.error?.message ?? 'Failed to delete role.');
      return;
    }
    await onChanged();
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
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded text-xs font-semibold text-white"
          style={brandStyle(settings.adminColor)}
        >
          <Plus className="w-3.5 h-3.5" /> New Role
        </button>
      </div>

      {error && !modalOpen && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-xs">
          {error}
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
                    disabled={count > 0}
                    title={count > 0 ? 'Reassign users before deleting this role' : 'Delete role'}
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

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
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
