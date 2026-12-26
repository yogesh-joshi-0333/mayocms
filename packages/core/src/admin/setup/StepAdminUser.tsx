import { UserCog } from 'lucide-react';
import type { SetupFormData } from './types';

interface StepAdminUserProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors: Record<string, string>;
}

export function StepAdminUser({ formData, onChange, errors }: StepAdminUserProps) {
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
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="adminPassword" className="block text-sm font-medium text-slate-200 mb-1.5">
              Password <span className="text-red-400">*</span>
            </label>
            <input
              id="adminPassword"
              type="password"
              value={formData.adminPassword}
              onChange={(e) => onChange({ adminPassword: e.target.value })}
              placeholder="Min 8 chars, A-z & 0-9"
              autoComplete="new-password"
              className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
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
              type="password"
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
