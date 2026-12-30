/** Settings → Privacy: AI crawlers, form-submission retention, personal-data export and erasure (tasks 126-128). */
import { useEffect, useState } from 'react';
import { brandStyle } from '../ui';
import { confirmDialog } from './Dialog';

interface PrivacySettings {
  aiCrawlersAllowed: boolean;
  formSubmissionRetentionDays: number;
  embedsClickToLoad: boolean;
}

export function PrivacyPanelView({
  settings, email, status,
}: {
  settings: PrivacySettings;
  email: string;
  status: { ok: boolean; text: string } | null;
}) {
  return (
    <section aria-labelledby="privacy-tools-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="privacy-tools-title" className="text-lg font-bold text-slate-100">People's data</h2>
        <p className="text-sm text-slate-400 mt-1">
          Export everything this site holds about a person, or erase them: their account and comments are
          anonymised, form entries holding their exact email address are deleted, and plugins are told to delete what they hold.
          Erasing cannot be undone.
        </p>
      </div>
      {status && (
        <div role={status.ok ? 'status' : 'alert'} className={`p-3 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {status.text}
        </div>
      )}
      <div className="space-y-3">
        <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
          <input type="checkbox" name="aiCrawlersAllowed" defaultChecked={settings.aiCrawlersAllowed} />
          Allow AI crawlers (GPTBot, ClaudeBot and similar) to read the public site
        </label>
        <p className="text-xs text-slate-400">
          Turning this off adds "stay out" rules to robots.txt. It is a request well-behaved crawlers obey, not a lock.
        </p>
        <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer">
          <input type="checkbox" name="embedsClickToLoad" defaultChecked={settings.embedsClickToLoad} />
          Load embeds (videos, maps) only after a visitor clicks
        </label>
        <p className="text-xs text-slate-400">
          On by default: no third-party request happens until the click. A single post or page can override this in its editor.
        </p>
        <div>
          <label htmlFor="privacy-retention-days" className="block text-sm font-medium text-slate-200 mb-1.5">
            Delete form submissions after (days, 0 = keep forever)
          </label>
          <input
            id="privacy-retention-days"
            name="formSubmissionRetentionDays"
            type="number"
            min={0}
            max={3650}
            defaultValue={settings.formSubmissionRetentionDays}
            className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
        </div>
      </div>
      <div>
        <label htmlFor="privacy-email" className="block text-sm font-medium text-slate-200 mb-1.5">
          Email address of the person
        </label>
        <input
          id="privacy-email"
          name="privacyEmail"
          type="email"
          defaultValue={email}
          placeholder="person@example.com"
          className="w-full max-w-md px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
        />
      </div>
    </section>
  );
}

export function PrivacyPanel({ adminColor, isSuperAdmin = false }: { adminColor?: string; isSuperAdmin?: boolean }) {
  const [settings, setSettings] = useState<PrivacySettings>({ aiCrawlersAllowed: true, formSubmissionRetentionDays: 0, embedsClickToLoad: true });
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/v1/settings');
      const json = (await res.json()) as { data?: Partial<PrivacySettings> };
      if (json.data) {
        setSettings({
          aiCrawlersAllowed: json.data.aiCrawlersAllowed ?? true,
          formSubmissionRetentionDays: json.data.formSubmissionRetentionDays ?? 0,
          embedsClickToLoad: json.data.embedsClickToLoad ?? true,
        });
      }
    })();
  }, []);

  const patch = async (body: Partial<PrivacySettings>) => {
    const next = { ...settings, ...body };
    setSettings(next);
    const res = await fetch('/api/v1/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    setStatus(res.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: 'Could not save.' });
  };

  const exportData = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/users/privacy/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      const json = (await res.json()) as { data?: unknown; error?: { message?: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Export failed.');
      const url = URL.createObjectURL(new Blob([JSON.stringify(json.data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'personal-data.json';
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ ok: true, text: 'Personal data downloaded.' });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : 'Export failed.' });
    } finally {
      setBusy(false);
    }
  };

  const erase = async () => {
    const sure = await confirmDialog({
      title: `Erase ${email}?`,
      message: 'Their account and comments are anonymised and form entries deleted. This cannot be undone.',
      confirmText: 'Erase this person',
    });
    if (!sure) return;
    setBusy(true);
    try {
      const res = await fetch('/api/v1/users/privacy/erase', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, confirm: true }),
      });
      const json = (await res.json()) as { data?: { commentsAnonymised: number; formSubmissionsDeleted: number }; error?: { message?: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Erase failed.');
      setStatus({ ok: true, text: `Erased. Comments anonymised: ${json.data.commentsAnonymised}, form submissions deleted: ${json.data.formSubmissionsDeleted}.` });
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : 'Erase failed.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onChange={(e) => {
        const t = e.target as HTMLInputElement;
        if (t.name === 'aiCrawlersAllowed') void patch({ aiCrawlersAllowed: t.checked });
        if (t.name === 'embedsClickToLoad') void patch({ embedsClickToLoad: t.checked });
        if (t.name === 'formSubmissionRetentionDays') void patch({ formSubmissionRetentionDays: Math.max(0, Number(t.value) || 0) });
        if (t.name === 'privacyEmail') setEmail(t.value);
      }}
    >
      <PrivacyPanelView settings={settings} email={email} status={status} />
      <div className="flex gap-3 mt-4">
        <button
          type="button" disabled={busy || !email} onClick={() => void exportData()}
          className="px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50" style={brandStyle(adminColor)}
        >
          Export this person's data
        </button>
        {isSuperAdmin ? (
          <button
            type="button" disabled={busy || !email} onClick={() => void erase()}
            className="px-4 py-2 rounded text-sm font-semibold bg-red-600 text-white disabled:opacity-50"
          >
            Erase this person
          </button>
        ) : (
          <p className="text-sm text-slate-400 self-center">Only a super-admin can erase a person.</p>
        )}
      </div>
    </div>
  );
}
