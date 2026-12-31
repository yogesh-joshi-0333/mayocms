import { useState } from 'react';
import { Check, Eye, EyeOff, Loader2, Mail, UserCog, X } from 'lucide-react';
import type { SetupFormData } from './types';

interface StepAdminUserProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors: Record<string, string>;
  /** Sends a test email to the admin address; resolves with what to tell the person. */
  onTestMail?: () => Promise<string>;
}

export function StepAdminUser({ formData, onChange, errors, onTestMail }: StepAdminUserProps) {
  const [mailState, setMailState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [showPassword, setShowPassword] = useState(false);
  const passwordChecks: Array<[string, boolean]> = [
    ['At least 8 characters', formData.adminPassword.length >= 8],
    ['A lowercase letter', /[a-z]/.test(formData.adminPassword)],
    ['A capital letter', /[A-Z]/.test(formData.adminPassword)],
    ['A number', /[0-9]/.test(formData.adminPassword)],
  ];
  const testMail = async () => {
    if (!onTestMail) return;
    setMailState({ busy: true, message: null });
    try {
      setMailState({ busy: false, message: await onTestMail() });
    } catch {
      setMailState({ busy: false, message: 'The test email could not be sent. You can set up email after installing, in Settings -> Email.' });
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200">
        <UserCog className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">Super Administrator Account</h2>
      </div>
      <p className="text-sm text-slate-400">
        Create the primary administrator account. Your password is stored in a safe, scrambled form.
      </p>

      <div className="space-y-4 mt-4">
        <div>
          <label htmlFor="adminUsername" className="block text-sm font-medium text-slate-200 mb-1.5">
            Username <span className="text-red-400">*</span>
          </label>
          <input
            id="adminUsername"
            type="text"
            value={formData.adminUsername}
            onChange={(e) => onChange({ adminUsername: e.target.value })}
            placeholder="admin"
            autoComplete="username"
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {errors.adminUsername && (
            <p className="text-xs text-red-400 mt-1">{errors.adminUsername}</p>
          )}
        </div>

        <div>
          <label htmlFor="adminEmail" className="block text-sm font-medium text-slate-200 mb-1.5">
            Email Address <span className="text-red-400">*</span>
          </label>
          <input
            id="adminEmail"
            type="email"
            value={formData.adminEmail}
            onChange={(e) => onChange({ adminEmail: e.target.value })}
            placeholder="admin@example.com"
            autoComplete="email"
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {errors.adminEmail && <p className="text-xs text-red-400 mt-1">{errors.adminEmail}</p>}
          {onTestMail && (
            <div className="mt-2 space-y-1.5">
              <button
                type="button"
                disabled={mailState.busy || !formData.adminEmail.trim()}
                onClick={() => void testMail()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              >
                {mailState.busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Mail className="w-3.5 h-3.5" aria-hidden="true" />}
                Send a test email
              </button>
              <p className="text-xs text-slate-500">
                Optional. Uses the mail server already set up on this server; if there is none, set up email after installing in Settings -&gt; Email.
              </p>
              {mailState.message && <p role="status" className="text-xs text-slate-300">{mailState.message}</p>}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="adminPassword" className="block text-sm font-medium text-slate-200 mb-1.5">
              Password <span className="text-red-400">*</span>
            </label>
            <div className="relative">
            <input
              id="adminPassword"
              type={showPassword ? 'text' : 'password'}
              value={formData.adminPassword}
              onChange={(e) => onChange({ adminPassword: e.target.value })}
              placeholder="Min 8 chars, A-z & 0-9"
              autoComplete="new-password"
              aria-describedby="adminPassword-rules"
              className="w-full px-3.5 py-2.5 pr-11 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded text-slate-400 hover:text-slate-100"
            >
              {showPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
            </button>
            </div>
            <ul id="adminPassword-rules" className="mt-1.5 space-y-0.5">
              {passwordChecks.map(([label, ok]) => (
                <li key={label} className={`flex items-center gap-1.5 text-xs ${ok ? 'text-emerald-400' : 'text-slate-400'}`}>
                  {ok ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <X className="w-3.5 h-3.5" aria-hidden="true" />}
                  {label}
                </li>
              ))}
            </ul>
            {errors.adminPassword && (
              <p className="text-xs text-red-400 mt-1">{errors.adminPassword}</p>
            )}
          </div>

          <div>
            <label htmlFor="confirmPassword" className="block text-sm font-medium text-slate-200 mb-1.5">
              Confirm Password <span className="text-red-400">*</span>
            </label>
            <input
              id="confirmPassword"
              type={showPassword ? 'text' : 'password'}
              value={formData.confirmPassword}
              onChange={(e) => onChange({ confirmPassword: e.target.value })}
              placeholder="Repeat password"
              autoComplete="new-password"
              className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {errors.confirmPassword && (
              <p className="text-xs text-red-400 mt-1">{errors.confirmPassword}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
