import { Palette } from 'lucide-react';
import type { SetupFormData } from './types';

interface StepBrandingProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors: Record<string, string>;
}

export function StepBranding({ formData, onChange, errors }: StepBrandingProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200">
        <Palette className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">White-Label Branding</h2>
      </div>
      <p className="text-sm text-slate-400">
        Customize your admin dashboard identity. Leave defaults or enter your agency/client branding.
      </p>

      <div className="space-y-4 mt-4">
        <div>
          <label htmlFor="brandName" className="block text-sm font-medium text-slate-200 mb-1.5">
            Admin Brand Name
          </label>
          <input
            id="brandName"
            type="text"
            value={formData.brandName}
            onChange={(e) => onChange({ brandName: e.target.value })}
            placeholder={formData.siteTitle || 'My CMS'}
            maxLength={100}
            className="w-full px-3.5 py-2.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="primaryColor" className="block text-sm font-medium text-slate-200 mb-1.5">
              Primary Accent Color
            </label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={formData.primaryColor}
                onChange={(e) => onChange({ primaryColor: e.target.value })}
                aria-label="Pick primary accent color"
                className="h-10 w-12 rounded cursor-pointer bg-slate-900 border border-slate-700 p-1"
              />
              <input
                id="primaryColor"
                type="text"
                value={formData.primaryColor}
                onChange={(e) => onChange({ primaryColor: e.target.value })}
                placeholder="#3b82f6"
                className="flex-1 px-3.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            {errors.primaryColor && (
              <p className="text-xs text-red-400 mt-1">{errors.primaryColor}</p>
            )}
          </div>

          <div>
            <label htmlFor="logoUrl" className="block text-sm font-medium text-slate-200 mb-1.5">
              Logo URL (Optional)
            </label>
            <input
              id="logoUrl"
              type="text"
              value={formData.logoUrl}
              onChange={(e) => onChange({ logoUrl: e.target.value })}
              placeholder="https://example.com/logo.svg"
              className="w-full px-3.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 flex items-center justify-between">
          <div>
            <p className="text-xs uppercase tracking-wider text-slate-400">Preview</p>
            <p className="text-sm font-semibold text-slate-100 mt-0.5">
              {formData.brandName || formData.siteTitle || 'Site Admin'}
            </p>
          </div>
          <span
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white"
            style={{ backgroundColor: /^#[0-9a-fA-F]{6}$/.test(formData.primaryColor) ? formData.primaryColor : '#3b82f6' }}
          >
            Primary Button
          </span>
        </div>
      </div>
    </div>
  );
}
