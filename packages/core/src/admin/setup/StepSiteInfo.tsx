import { Globe } from 'lucide-react';
import type { SetupFormData } from './types';
import { timeZoneNames } from '../../shared/site-date';

interface StepSiteInfoProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors: Record<string, string>;
}

const SITE_KIND_CHOICES: Array<{ value: SetupFormData['siteKind']; label: string }> = [
  { value: '', label: 'Not sure yet' },
  { value: 'blog', label: 'A blog' },
  { value: 'business', label: 'A business or service' },
  { value: 'shop', label: 'A shop' },
  { value: 'portfolio', label: 'A portfolio' },
  { value: 'course', label: 'A course or school' },
];

export function StepSiteInfo({ formData, onChange, errors }: StepSiteInfoProps) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200">
        <Globe className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">Site Information</h2>
      </div>
      <p className="text-sm text-slate-400">
        Set your website&apos;s public title and tagline. You can change these anytime in Settings.
      </p>

      <div className="space-y-4 mt-4">
        <div>
          <label htmlFor="siteTitle" className="block text-sm font-medium text-slate-200 mb-1.5">
            Site Title <span className="text-red-400">*</span>
          </label>
          <input
            id="siteTitle"
            type="text"
            value={formData.siteTitle}
            onChange={(e) => onChange({ siteTitle: e.target.value })}
            placeholder="e.g., Acme Digital Studio"
            maxLength={100}
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {errors.siteTitle && <p className="text-xs text-red-400 mt-1">{errors.siteTitle}</p>}
        </div>

        <div>
          <label htmlFor="tagline" className="block text-sm font-medium text-slate-200 mb-1.5">
            Tagline
          </label>
          <input
            id="tagline"
            type="text"
            value={formData.tagline}
            onChange={(e) => onChange({ tagline: e.target.value })}
            placeholder="e.g., Fast, modern publishing built with JavaScript"
            maxLength={200}
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label htmlFor="timezone" className="block text-sm font-medium text-slate-200 mb-1.5">
            Time zone
          </label>
          <input
            id="timezone"
            type="text"
            list="timezone-list"
            value={formData.timezone}
            onChange={(e) => onChange({ timezone: e.target.value })}
            placeholder="e.g., Asia/Kolkata"
            maxLength={60}
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <datalist id="timezone-list">
            {timeZoneNames().map((tz) => <option key={tz} value={tz} />)}
          </datalist>
          {errors.timezone && <p className="text-xs text-red-400 mt-1">{errors.timezone}</p>}
          <p className="text-xs text-slate-500 mt-1">Used for scheduled posts and dates. We guessed it from your browser.</p>
        </div>

        <div>
          <label htmlFor="siteKind" className="block text-sm font-medium text-slate-200 mb-1.5">
            What are you building?
          </label>
          <select
            id="siteKind"
            value={formData.siteKind}
            onChange={(e) => onChange({ siteKind: e.target.value as SetupFormData['siteKind'] })}
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            {SITE_KIND_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <p className="text-xs text-slate-500 mt-1">Optional. We only remember it; nothing is installed until you approve each suggestion.</p>
        </div>
      </div>
    </div>
  );
}
