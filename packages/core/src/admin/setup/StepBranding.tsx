import { useRef, useState, type ChangeEvent } from 'react';
import { Loader2, Palette, Upload, X } from 'lucide-react';
import type { SetupFormData } from './types';
import { plainErrorMessage } from '../ui';

interface StepBrandingProps {
  formData: SetupFormData;
  onChange: (patch: Partial<SetupFormData>) => void;
  errors: Record<string, string>;
  telemetryAvailable?: boolean;
}

export function StepBranding({ formData, onChange, errors, telemetryAvailable }: StepBrandingProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleLogoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingLogo(true);
    setUploadError(null);
    try {
      const body = new FormData();
      body.append('file', file);
      const res = await fetch('/api/v1/setup/logo', { method: 'POST', body, headers: { 'X-Mayo-Setup-Token': formData.setupCode } });
      const json = (await res.json()) as {
        success: boolean;
        data?: { url: string };
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to upload logo.');
      }
      onChange({ logoUrl: json.data.url });
    } catch (err) {
      setUploadError(plainErrorMessage(err, 'Logo upload failed.'));
    } finally {
      setUploadingLogo(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-slate-200">
        <Palette className="w-5 h-5 text-blue-400" />
        <h2 className="text-lg font-semibold">Your site's look</h2>
      </div>
      <p className="text-sm text-slate-400">
        The name shown at the top of this admin, and the main colour of your public site (buttons and links). You can change both later in Settings.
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
            className="w-full px-3.5 py-2.5 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="primaryColor" className="block text-sm font-medium text-slate-200 mb-1.5">
              Main colour of your site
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
                placeholder="#2563eb"
                className="flex-1 px-3.5 py-2 rounded bg-slate-900 border border-slate-700 text-slate-100 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            {errors.primaryColor && (
              <p className="text-xs text-red-400 mt-1">{errors.primaryColor}</p>
            )}
          </div>

          <div>
            <label htmlFor="logoUrl" className="block text-sm font-medium text-slate-200 mb-1.5">
              Logo (Optional)
            </label>
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  id="setupLogoFile"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => void handleLogoUpload(e)}
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={uploadingLogo}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-medium disabled:opacity-50"
                >
                  {uploadingLogo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  {uploadingLogo ? 'Uploading...' : 'Upload Logo'}
                </button>
                {formData.logoUrl && (
                  <>
                    <img src={formData.logoUrl} alt="Site logo preview" className="h-8 w-8 rounded object-cover border border-slate-700" />
                    <button
                      type="button"
                      onClick={() => onChange({ logoUrl: '' })}
                      aria-label="Clear logo"
                      className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
              {uploadError && <p className="text-xs text-red-400">{uploadError}</p>}
              <input
                id="logoUrl"
                type="text"
                value={formData.logoUrl}
                onChange={(e) => onChange({ logoUrl: e.target.value })}
                placeholder="Or paste logo URL (https://example.com/logo.png)"
                className="w-full px-3.5 py-2 rounded bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
        </div>

        <div className="p-4 rounded-3xl glass flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-400">Preview</p>
            <p className="text-sm font-semibold text-slate-100 mt-0.5">
              {formData.brandName || formData.siteTitle || 'Site Admin'}
            </p>
          </div>
          <span
            className="px-3 py-1.5 rounded text-xs font-semibold text-white"
            style={{ backgroundColor: /^#[0-9a-fA-F]{6}$/.test(formData.primaryColor) ? formData.primaryColor : '#3b82f6' }}
          >
            Primary Button
          </span>
        </div>

        {telemetryAvailable && (
          <div>
            <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={formData.telemetry}
                onChange={(e) => onChange({ telemetry: e.target.checked })}
                aria-describedby="telemetry-help"
                className="mt-0.5"
              />
              Send anonymous usage statistics once a week (optional)
            </label>
            <p id="telemetry-help" className="text-xs text-slate-400 mt-1 ml-6">
              Versions, OS, database type, rough counts and enabled features only. No URLs, emails, names or content.
              You can see the exact data and turn it off any time in Settings → Privacy.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
