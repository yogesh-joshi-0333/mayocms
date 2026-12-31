import { useState } from 'react';
import { Loader2, Upload } from 'lucide-react';
import { plainErrorMessage } from '../ui';

/**
 * "Start from an existing site" (HO14): upload the one file `mayo site:export` made on the old
 * site. The setup code from step 1 guards the call; the server refuses when this database
 * already holds a site, so nothing here can replace a running site.
 */
export function StepImportSite({
  setupCode,
  onImported,
}: {
  setupCode: string;
  onImported: (redirectUrl: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!file) {
      setError('Choose the site transfer file first.');
      return;
    }
    if (!setupCode.trim()) {
      setError('Enter the setup code above first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.append('file', file);
      if (url.trim()) body.append('url', url.trim());
      if (passphrase) body.append('passphrase', passphrase);
      const res = await fetch('/api/v1/setup/import-site', {
        method: 'POST',
        headers: { 'X-Mayo-Setup-Token': setupCode },
        body,
      });
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        data?: { redirectUrl?: string };
        error?: { message?: string };
      } | null;
      if (!res.ok || !json?.success) {
        throw new Error(json?.error?.message ?? 'The site could not be imported.');
      }
      onImported(json.data?.redirectUrl ?? '/admin/login');
    } catch (err) {
      setError(plainErrorMessage(err, 'The site could not be imported.'));
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none';
  return (
    <div className="mt-6 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <h3 className="text-sm font-semibold text-slate-100">Start from an existing site</h3>
      <p className="mt-1 text-xs text-slate-400">
        Finished your site on your computer or another host? On the old site run{' '}
        <code className="text-slate-200">mayo site:export site.zip</code>, then choose that file here.
        Content, pictures, themes and plugins come with it; sign in afterwards with the same user
        name and password. Two-factor, passkeys and app passwords are set up again here.
      </p>
      <div className="mt-3 space-y-2">
        <input
          type="file"
          accept=".zip,.enc,application/zip"
          aria-label="Site transfer file"
          className={inputClass}
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="New site address, e.g. https://example.com (optional)"
          aria-label="New site address"
          className={inputClass}
        />
        <input
          type="password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          placeholder="Passphrase, only if the file was locked (optional)"
          aria-label="Transfer file passphrase"
          className={inputClass}
        />
      </div>
      {error && <p className="mt-2 text-xs text-red-400" role="alert">{error}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => void submit()}
        className="mt-3 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
        {busy ? 'Importing your site…' : 'Import this site'}
      </button>
    </div>
  );
}
