import { ArrowRight, CheckCircle2 } from 'lucide-react';

/** The `.env` line for the address the owner used in the browser (origin only, no path or trailing slash). */
export function siteUrlLine(address: string): string {
  let origin = address.trim();
  try {
    origin = new URL(origin).origin;
  } catch {
    origin = origin.replace(/\/+$/, '');
  }
  return `SITE_URL=${origin}`;
}

interface InstallCompleteProps {
  redirectUrl: string;
  /** The address the browser used for setup, e.g. window.location.origin. */
  siteUrl: string;
}

/** Last screen of the wizard. The wizard does not write `.env`, so it shows the SITE_URL line to add by hand. */
export function InstallComplete({ redirectUrl, siteUrl }: InstallCompleteProps) {
  const line = siteUrlLine(siteUrl);
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="max-w-md w-full rounded-3xl glass-strong border-emerald-500/30 p-8 text-center shadow-2xl">
        <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto mb-4" />
        <h1 className="text-2xl font-bold text-slate-100">Installation Complete!</h1>
        <p className="text-sm text-slate-400 mt-2 mb-6">
          Your database is initialized, your Super Admin account is ready, and setup is locked.
        </p>
        <div className="text-left mb-6 rounded-xl border border-slate-700 bg-slate-900/60 p-4">
          <p className="text-sm text-slate-300">
            You set up this site at <strong className="text-slate-100">{line.slice('SITE_URL='.length)}</strong>.
            Add this line to the <code>.env</code> file in your site folder and restart Mayo, so links, feeds and
            emails use that address:
          </p>
          <pre className="mt-3 rounded bg-slate-950 px-3 py-2 text-xs text-emerald-300 overflow-x-auto select-all">
            <code>{line}</code>
          </pre>
          <p className="text-xs text-slate-400 mt-2">
            Use your public address instead if visitors reach the site by another name (for example your domain).
          </p>
        </div>
        <a
          href={redirectUrl}
          className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition"
        >
          Continue to Login <ArrowRight className="w-4 h-4" />
        </a>
      </div>
    </div>
  );
}
