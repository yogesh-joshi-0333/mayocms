import { ArrowRight, CheckCircle2 } from 'lucide-react';

interface InstallCompleteProps {
  redirectUrl: string;
  /** The address the browser used for setup: window.location.origin. */
  siteUrl: string;
}

/** Last screen of the wizard. It says where to set the public address, which links and emails use. */
export function InstallComplete({ redirectUrl, siteUrl }: InstallCompleteProps) {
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
            You set up this site at <strong className="text-slate-100">{siteUrl}</strong>.
            After you log in, open <strong className="text-slate-100">Settings → Site address</strong> and enter the
            address your visitors use, so links, feeds and emails are right.
          </p>
        </div>
        <div className="text-left mb-6 rounded-xl border border-slate-700 bg-slate-900/60 p-4">
          <p className="text-sm font-medium text-slate-100 mb-2">Your first steps</p>
          <ol className="list-decimal list-inside space-y-1 text-sm text-slate-300">
            <li>Log in and check Settings → Email, so password resets and notices can be sent.</li>
            <li>Pick a look in Themes.</li>
            <li>Write and publish your first post or page.</li>
            <li>Open your site and see it live.</li>
          </ol>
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
