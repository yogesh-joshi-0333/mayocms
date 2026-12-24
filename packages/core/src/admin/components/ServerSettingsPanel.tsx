/** One group of server settings (Settings → Email, File storage, …). The server describes the fields and checks them. */
import { useEffect, useState, type FormEvent } from 'react';
import { brandStyle } from '../ui';

interface Field {
  key: string;
  label: string;
  help: string;
  type: 'text' | 'number' | 'secret' | 'select';
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default: string;
  locked: boolean;
  value: string;
  hasValue: boolean;
}

interface Group {
  id: string;
  title: string;
  description: string;
  test: string | null;
  fields: Field[];
}

const INPUT = 'w-full px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm disabled:opacity-60';

export function ServerSettingsPanel({ groupId, adminColor }: { groupId: string; adminColor?: string }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const call = async <T,>(path: string, init?: RequestInit): Promise<T | null> => {
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/settings/server${path}`, init);
      const json = (await res.json()) as { data?: T; error?: { message?: string } };
      if (res.ok && json.data) return json.data;
      setStatus({ ok: false, text: json.error?.message ?? 'The request failed.' });
    } catch {
      setStatus({ ok: false, text: 'Could not reach the server.' });
    } finally {
      setBusy(false);
    }
    return null;
  };

  const show = (groups: Group[] | null) => {
    const next = groups?.find((g) => g.id === groupId);
    if (!next) return false;
    setGroup(next);
    setValues(Object.fromEntries(next.fields.filter((f) => f.type !== 'secret').map((f) => [f.key, f.value])));
    return true;
  };

  useEffect(() => {
    void call<Group[]>('').then(show);
    // The parent gives each group its own key, so this runs once per tab.
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    // A secret is sent only when something was typed, so an empty box keeps the saved one.
    const body = JSON.stringify({ values: Object.fromEntries(Object.entries(values).filter(([key, v]) => v || group?.fields.find((f) => f.key === key)?.type !== 'secret')) });
    if (show(await call<Group[]>(`/${groupId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }))) {
      setStatus({ ok: true, text: group?.test ? 'Saved. Use the test button to check it.' : 'Saved. The change works now.' });
    }
  };

  const test = async () => {
    const data = await call<{ message: string }>(`/${groupId}/test`, { method: 'POST' });
    if (data) setStatus({ ok: true, text: data.message });
  };

  const allLocked = group?.fields.every((f) => f.locked) ?? false;

  return (
    <section aria-labelledby={`${groupId}-title`} className="rounded-3xl glass p-6 space-y-5">
      {group && (
        <div>
          <h2 id={`${groupId}-title`} className="text-lg font-bold text-slate-100">{group.title}</h2>
          <p className="text-sm text-slate-400 mt-1">{group.description}</p>
        </div>
      )}
      {status && (
        <div role={status.ok ? 'status' : 'alert'} className={`p-3 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {status.text}
        </div>
      )}
      {group && (
        <form onSubmit={(e) => void save(e)} className="space-y-5">
          {group.fields.map((f) => {
            const id = `server-${f.key}`;
            const common = { id, disabled: f.locked, 'aria-describedby': `${id}-help`, className: INPUT, value: values[f.key] ?? '' };
            const change = (value: string) => setValues({ ...values, [f.key]: value });
            return (
              <div key={f.key}>
                <label htmlFor={id} className="block text-sm font-medium text-slate-200 mb-1.5">{f.label}</label>
                {f.type === 'select' ? (
                  <select {...common} onChange={(e) => change(e.target.value)}>
                    {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (
                  <input
                    {...common}
                    type={f.type === 'secret' ? 'password' : f.type}
                    autoComplete={f.type === 'secret' ? 'new-password' : 'off'}
                    placeholder={f.type === 'secret' && f.hasValue ? 'Saved. Leave empty to keep it.' : f.placeholder}
                    onChange={(e) => change(e.target.value)}
                  />
                )}
                <p id={`${id}-help`} className="mt-1 text-xs text-slate-400">
                  {f.help}
                  {f.default && f.type !== 'select' && f.key !== 'SITE_URL' && f.key !== 'SMTP_FROM' ? ` Default: ${f.default}.` : ''}
                  {f.locked ? ' Set on the server, so it cannot be changed here.' : ''}
                </p>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-3">
            {!allLocked && (
              <button type="submit" disabled={busy} className="px-5 py-2.5 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(adminColor)}>
                Save Changes
              </button>
            )}
            {group.test && (
              <button type="button" disabled={busy} onClick={() => void test()} className="px-4 py-2 rounded bg-slate-900 border border-slate-700 text-slate-200 hover:bg-slate-800 text-sm font-medium disabled:opacity-60">
                {group.test}
              </button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
