/** Settings → Privacy: AI crawlers, form-submission retention, personal-data export and erasure (tasks 126-128). */
import { useEffect, useState, type ReactNode } from 'react';
import { brandStyle, failureMessage, plainErrorMessage } from '../ui';
import { confirmDialog } from './Dialog';
import { AI_CRAWLERS } from '../../shared/seo';

interface PrivacySettings {
  aiCrawlersAllowed: boolean;
  aiCrawlersBlocked: string[];
  formSubmissionRetentionDays: number;
  commentIpRetentionDays: number;
  commentSpamRetentionDays: number;
  embedsClickToLoad: boolean;
}

type Status = { ok: boolean; text: string };

function StatusLine({ status }: { status: Status | null }) {
  if (!status) return null;
  return (
    <div role={status.ok ? 'status' : 'alert'} className={`p-3 rounded border text-sm ${status.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
      {status.text}
    </div>
  );
}

const DAY_FIELDS = ['formSubmissionRetentionDays', 'commentIpRetentionDays', 'commentSpamRetentionDays'] as const;

/** The day field an input stands for, with the number typed; null for any other input or a number out of range. */
export function retentionChange(name: string, value: string): Partial<PrivacySettings> | null {
  const field = DAY_FIELDS.find((f) => f === name);
  const days = Number(value);
  if (!field || value.trim() === '' || !Number.isInteger(days) || days < 0 || days > 3650) return null;
  return { [field]: days };
}

export function PrivacyPanelView({
  settings, email, status, personStatus = null, legalStatus = null, onInsertLegal, legalBusy = false, children,
}: {
  settings: PrivacySettings;
  email: string;
  status: Status | null;
  personStatus?: Status | null;
  legalStatus?: Status | null;
  onInsertLegal?: () => void;
  legalBusy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-6">
    <section aria-labelledby="privacy-settings-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="privacy-settings-title" className="text-lg font-bold text-slate-100">Visitors and AI crawlers</h2>
        <p className="text-sm text-slate-400 mt-1">Each change here is saved by itself; there is no save button.</p>
      </div>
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
        <fieldset>
          <legend className="text-sm font-medium text-slate-200 mb-1.5">Block these AI crawlers one by one</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {AI_CRAWLERS.map((bot) => (
              <label key={bot} className="flex items-center gap-1.5 text-sm text-slate-200 cursor-pointer">
                <input type="checkbox" name="aiCrawlersBlocked" value={bot} defaultChecked={(settings.aiCrawlersBlocked ?? []).includes(bot)} />
                {bot}
              </label>
            ))}
          </div>
          <p className="text-xs text-slate-400 mt-1">Used when AI crawlers are allowed in general; turning the switch above off blocks all of them.</p>
        </fieldset>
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
        <div>
          <label htmlFor="privacy-comment-ip-days" className="block text-sm font-medium text-slate-200 mb-1.5">
            Clear comment IP addresses after (days, 0 = keep forever)
          </label>
          <input id="privacy-comment-ip-days" name="commentIpRetentionDays" type="number" min={0} max={3650}
            defaultValue={settings.commentIpRetentionDays}
            className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
        </div>
        <div>
          <label htmlFor="privacy-comment-spam-days" className="block text-sm font-medium text-slate-200 mb-1.5">
            Delete spam and trash comments after (days, 0 = keep forever)
          </label>
          <input id="privacy-comment-spam-days" name="commentSpamRetentionDays" type="number" min={0} max={3650}
            defaultValue={settings.commentSpamRetentionDays}
            className="w-32 px-3.5 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm" />
        </div>
      </div>
      <StatusLine status={status} />
    </section>
    <section aria-labelledby="privacy-tools-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="privacy-tools-title" className="text-lg font-bold text-slate-100">One person's data</h2>
        <p className="text-sm text-slate-400 mt-1">
          Export everything this site holds about a person, or erase them: their account and comments are
          anonymised, form entries holding their exact email address are deleted, and plugins are told to delete what they hold.
          Erasing cannot be undone.
        </p>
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
      {children}
      <StatusLine status={personStatus} />
    </section>
    <section aria-labelledby="privacy-legal-title" className="rounded-3xl glass p-6 space-y-5">
      <div>
        <h2 id="privacy-legal-title" className="text-lg font-bold text-slate-100">Privacy, terms and returns pages</h2>
        <p className="text-sm text-slate-400 mt-1">
          Add starter texts for a privacy policy, terms of use and a returns and refunds policy.
          They are added as <strong>draft pages only</strong> — nothing is published for you, and a page
          that already exists is never overwritten. They are templates, not legal advice: replace every
          placeholder and have a lawyer check them before you publish.
        </p>
      </div>
      <button
        type="button" disabled={legalBusy} onClick={onInsertLegal}
        className="px-4 py-2 rounded text-sm font-semibold bg-slate-700 text-white disabled:opacity-50"
      >
        Add the three starter pages as drafts
      </button>
      <StatusLine status={legalStatus} />
    </section>
    </div>
  );
}

export function PrivacyPanel({ adminColor, isSuperAdmin = false }: { adminColor?: string; isSuperAdmin?: boolean }) {
  const [settings, setSettings] = useState<PrivacySettings>({ aiCrawlersAllowed: true, aiCrawlersBlocked: [], formSubmissionRetentionDays: 0, commentIpRetentionDays: 0, commentSpamRetentionDays: 0, embedsClickToLoad: true });
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [personStatus, setPersonStatus] = useState<Status | null>(null);
  const [legalStatus, setLegalStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/v1/settings');
      const json = (await res.json()) as { data?: Partial<PrivacySettings> };
      if (json.data) {
        setSettings({
          aiCrawlersAllowed: json.data.aiCrawlersAllowed ?? true,
          aiCrawlersBlocked: json.data.aiCrawlersBlocked ?? [],
          formSubmissionRetentionDays: json.data.formSubmissionRetentionDays ?? 0,
          commentIpRetentionDays: json.data.commentIpRetentionDays ?? 0,
          commentSpamRetentionDays: json.data.commentSpamRetentionDays ?? 0,
          embedsClickToLoad: json.data.embedsClickToLoad ?? true,
        });
        setLoaded(true);
      }
    })();
  }, []);

  const patch = async (body: Partial<PrivacySettings>) => {
    const next = { ...settings, ...body };
    setSettings(next);
    const res = await fetch('/api/v1/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    setStatus(res.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: await failureMessage(res, 'Could not save.') });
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
      setPersonStatus({ ok: true, text: 'Personal data downloaded.' });
    } catch (err) {
      setPersonStatus({ ok: false, text: plainErrorMessage(err, 'Export failed.') });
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
      const json = (await res.json()) as { data?: { commentsAnonymised: number; formSubmissionsDeleted: number; pluginFailures?: Array<{ plugin: string }> }; error?: { message?: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Erase failed.');
      setPersonStatus({ ok: !json.data.pluginFailures?.length, text: `Erased. Comments anonymised: ${json.data.commentsAnonymised}, form submissions deleted: ${json.data.formSubmissionsDeleted}.${json.data.pluginFailures?.length ? ` Warning: these plugins failed to erase their data: ${json.data.pluginFailures.map((f) => f.plugin).join(', ')}.` : ''}` });
    } catch (err) {
      setPersonStatus({ ok: false, text: plainErrorMessage(err, 'Erase failed.') });
    } finally {
      setBusy(false);
    }
  };

  const insertLegal = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/tools/legal-templates', { method: 'POST' });
      const json = (await res.json()) as { data?: { added: Array<{ slug: string }>; skipped: string[] }; error?: { message?: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? 'Could not add the starter pages.');
      const { added, skipped } = json.data;
      setLegalStatus({
        ok: true,
        text: added.length
          ? `Added as drafts: ${added.map((a) => a.slug).join(', ')}. Edit them under Pages, then publish when a lawyer has checked them.${skipped.length ? ` Already there, left as they are: ${skipped.join(', ')}.` : ''}`
          : `Nothing added: ${skipped.join(', ')} already exist and were left as they are.`,
      });
    } catch (err) {
      setLegalStatus({ ok: false, text: plainErrorMessage(err, 'Could not add the starter pages.') });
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
        if (t.name === 'aiCrawlersBlocked') {
          const boxes = (e.currentTarget as HTMLElement).querySelectorAll<HTMLInputElement>('input[name="aiCrawlersBlocked"]:checked');
          void patch({ aiCrawlersBlocked: [...boxes].map((b) => b.value) });
        }
        if (t.name === 'privacyEmail') setEmail(t.value);
      }}
      // Only when the field is left: saving on every key stored "3" on the way to "365", and the
      // daily clean-up deletes by that number.
      onBlur={(e) => {
        const t = e.target as HTMLInputElement;
        const change = retentionChange(t.name, t.value);
        if (change) {
          if (settings[t.name as (typeof DAY_FIELDS)[number]] !== Number(t.value)) void patch(change);
        } else if ((DAY_FIELDS as readonly string[]).includes(t.name)) {
          setStatus({ ok: false, text: 'Not saved: write a whole number of days from 0 to 3650.' });
        }
      }}
    >
      {/* The fields keep their first value, so they are made anew once the saved values are here. */}
      <PrivacyPanelView key={String(loaded)} settings={settings} email={email} status={status} personStatus={personStatus} legalStatus={legalStatus} legalBusy={busy} onInsertLegal={() => void insertLegal()}>
      <div className="flex flex-wrap gap-3">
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
      </PrivacyPanelView>
    </div>
  );
}
