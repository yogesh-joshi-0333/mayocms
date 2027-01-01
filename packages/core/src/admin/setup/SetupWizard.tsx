import { useCallback, useEffect, useRef, useState } from 'react';
import { BetaNotice } from '../BetaNotice';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Rocket } from 'lucide-react';
import { StepHealth } from './StepHealth';
import { StepImportSite } from './StepImportSite';
import { StepDatabase } from './StepDatabase';
import { StepSiteInfo } from './StepSiteInfo';
import { StepAdminUser } from './StepAdminUser';
import { StepBranding } from './StepBranding';
import { InstallComplete } from './InstallComplete';
import type { SetupFormData, SystemHealthReport } from './types';
import { isValidTimeZone } from '../../shared/site-date';
import { SETUP_DRAFT_KEY, parseSetupDraft, serializeSetupDraft } from './setup-draft';
import { plainErrorMessage } from '../ui';

const STEPS = [
  { id: 1, label: 'Health' },
  { id: 2, label: 'Database' },
  { id: 3, label: 'Site Info' },
  { id: 4, label: 'Admin' },
  { id: 5, label: 'Branding' },
] as const;

/** The visitor's own zone is the best first guess; the server rejects anything it does not know. */
function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const INITIAL_FORM: SetupFormData = {
  databaseType: 'sqlite',
  databaseUrl: '',
  siteTitle: '',
  tagline: '',
  timezone: browserTimeZone(),
  adminUsername: 'admin',
  adminEmail: '',
  adminPassword: '',
  confirmPassword: '',
  brandName: '',
  primaryColor: '#2563eb',
  logoUrl: '',
  telemetry: false,
  siteKind: '',
  setupCode: '',
};

export function SetupWizard() {
  // A reload keeps the safe fields (U25); passwords, the setup code and the
  // database address are never stored and are typed again.
  const [restored] = useState(() => {
    try { return parseSetupDraft(sessionStorage.getItem(SETUP_DRAFT_KEY), INITIAL_FORM); } catch { return null; }
  });
  const [step, setStep] = useState<number>(restored?.step ?? 1);
  const [formData, setFormData] = useState<SetupFormData>(restored?.form ?? INITIAL_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [installedRedirect, setInstalledRedirect] = useState<string | null>(null);

  const [health, setHealth] = useState<SystemHealthReport | null>(null);
  const [healthLoading, setHealthLoading] = useState<boolean>(true);
  const [healthError, setHealthError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    setHealthError(null);
    try {
      const res = await fetch('/api/v1/setup/health');
      const json = (await res.json()) as {
        success: boolean;
        data?: SystemHealthReport;
        error?: { message: string };
      };
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error?.message ?? 'Failed to fetch health check.');
      }
      setHealth(json.data);
    } catch (err) {
      setHealthError(plainErrorMessage(err, 'Unable to reach server.'));
    } finally {
      setHealthLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  useEffect(() => {
    try { sessionStorage.setItem(SETUP_DRAFT_KEY, serializeSetupDraft(step, formData)); } catch { /* storage may be blocked */ }
  }, [step, formData]);

  // Moving to another step moves focus to its heading, so keyboard and screen reader
  // users hear the new step instead of staying on the footer button. Not on first load.
  const bodyRef = useRef<HTMLDivElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    const heading = bodyRef.current?.querySelector('h2');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, [step]);

  const updateForm = (patch: Partial<SetupFormData>) => {
    setFormData((prev) => ({ ...prev, ...patch }));
    setErrors({});
    setSubmitError(null);
  };

  const validateCurrentStep = (): boolean => {
    const nextErrors: Record<string, string> = {};

    if (step === 1) {
      if (
        !health ||
        !health.isNodeSupported ||
        !health.permissions.dataDirectoryWritable ||
        !health.permissions.uploadsDirectoryWritable
      ) {
        setSubmitError('All system readiness checks must pass before continuing.');
        return false;
      }
      if (!formData.setupCode.trim()) {
        setErrors({ setupCode: 'Enter the setup code shown in the terminal where Mayo started.' });
        return false;
      }
    }

    if (step === 2 && formData.databaseType !== 'sqlite') {
      const url = formData.databaseUrl.trim();
      const isPg = formData.databaseType === 'postgres';
      if (!url) {
        nextErrors.databaseUrl = `${isPg ? 'PostgreSQL' : 'MySQL'} connection URL is required.`;
      } else if (!(isPg ? /^postgres(?:ql)?:\/\//i : /^(?:mysql|mariadb):\/\//i).test(url)) {
        nextErrors.databaseUrl = isPg
          ? 'URL must start with postgres:// or postgresql://.'
          : 'URL must start with mysql:// or mariadb://.';
      }
    }

    if (step === 3) {
      if (!formData.siteTitle.trim()) {
        nextErrors.siteTitle = 'Site title is required.';
      }
      if (formData.timezone.trim() && !isValidTimeZone(formData.timezone)) {
        nextErrors.timezone = 'Unknown time zone. Start typing and pick one from the list, like Asia/Kolkata or Europe/Berlin.';
      }
    }

    if (step === 4) {
      if (!/^[a-zA-Z0-9_-]{3,30}$/.test(formData.adminUsername.trim())) {
        nextErrors.adminUsername =
          'Username must be 3–30 characters (letters, numbers, _ or -).';
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.adminEmail.trim())) {
        nextErrors.adminEmail = 'Please enter a valid email address.';
      }
      if (
        formData.adminPassword.length < 8 ||
        !/[a-z]/.test(formData.adminPassword) ||
        !/[A-Z]/.test(formData.adminPassword) ||
        !/[0-9]/.test(formData.adminPassword)
      ) {
        nextErrors.adminPassword =
          'Password must be 8+ chars with a lowercase letter, a capital letter and a number.';
      }
      if (formData.adminPassword !== formData.confirmPassword) {
        nextErrors.confirmPassword = 'Passwords do not match.';
      }
    }

    if (step === 5) {
      if (formData.primaryColor && !/^#[0-9a-fA-F]{6}$/.test(formData.primaryColor)) {
        nextErrors.primaryColor = 'Color must be a 6-digit hex code (e.g., #3b82f6).';
      }
    }

    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleNext = async () => {
    if (!validateCurrentStep()) return;
    if (step === 1) {
      // Check the setup code now, not after every other step is filled in.
      const res = await fetch('/api/v1/setup/check-code', { method: 'POST', headers: { 'X-Mayo-Setup-Token': formData.setupCode } }).catch(() => null);
      if (!res?.ok) {
        const json = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
        setErrors({ setupCode: json?.error?.message ?? 'Could not check the setup code. Is Mayo still running?' });
        return;
      }
      setErrors({});
    }
    if (step === 2 && formData.databaseType !== 'sqlite' && !health?.configuredDatabase) {
      // A database that does not answer is said here, not after every other step is filled in.
      setSubmitting(true);
      const res = await fetch('/api/v1/setup/test-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': formData.setupCode },
        body: JSON.stringify({ databaseType: formData.databaseType, databaseUrl: formData.databaseUrl.trim() }),
      }).catch(() => null);
      const json = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setSubmitting(false);
      if (!res?.ok) {
        setErrors({ databaseUrl: json?.error?.message ?? 'Could not check the database. Is Mayo still running?' });
        return;
      }
    }
    setStep(Math.min(5, step + 1));
  };

  /** Test email to the admin address, with the setup code; the server only uses its own configured mail server. */
  const handleTestMail = async (): Promise<string> => {
    const res = await fetch('/api/v1/setup/test-mail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': formData.setupCode },
      body: JSON.stringify({ adminEmail: formData.adminEmail.trim() }),
    });
    const json = (await res.json().catch(() => null)) as { data?: { message?: string }; error?: { message?: string } } | null;
    return json?.data?.message ?? json?.error?.message ?? 'The test email could not be sent. You can set up email after installing, in Settings -> Email.';
  };

  const handleBack = () => {
    setErrors({});
    setSubmitError(null);
    setStep((s) => Math.max(1, s - 1));
  };

  const handleInstall = async () => {
    if (!validateCurrentStep()) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      const res = await fetch('/api/v1/setup/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': formData.setupCode },
        body: JSON.stringify({
          siteTitle: formData.siteTitle.trim(),
          tagline: formData.tagline.trim(),
          timezone: formData.timezone.trim() || undefined,
          adminUsername: formData.adminUsername.trim(),
          adminEmail: formData.adminEmail.trim(),
          adminPassword: formData.adminPassword,
          databaseType: formData.databaseType,
          ...(formData.databaseType !== 'sqlite' ? { databaseUrl: formData.databaseUrl.trim() } : {}),
          branding: {
            brandName: formData.brandName.trim() || formData.siteTitle.trim(),
            primaryColor: formData.primaryColor,
            logoUrl: formData.logoUrl.trim() || undefined,
          },
          telemetry: Boolean(health?.telemetryAvailable) && formData.telemetry,
          ...(formData.siteKind ? { siteKind: formData.siteKind } : {}),
        }),
      });

      const json = (await res.json()) as {
        success: boolean;
        data?: { redirectUrl: string };
        error?: { message: string };
      };

      if (!res.ok || !json.success) {
        throw new Error(json.error?.message ?? 'Installation failed.');
      }

      try { sessionStorage.removeItem(SETUP_DRAFT_KEY); } catch { /* storage may be blocked */ }
      setInstalledRedirect(json.data?.redirectUrl ?? '/admin/login');
    } catch (err) {
      setSubmitError(plainErrorMessage(err, 'Unexpected installation error.'));
    } finally {
      setSubmitting(false);
    }
  };

  if (health?.isInstalled && !installedRedirect) {
    return (
      <main className="min-h-dvh flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-3xl glass-strong p-8 text-center shadow-2xl">
          <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-4" />
          <h1 className="text-xl font-bold text-slate-100">Already Installed</h1>
          <p className="text-sm text-slate-400 mt-2 mb-6">
            This platform has already been configured and locked.
          </p>
          <a
            href="/admin"
            className="inline-flex items-center justify-center px-5 py-2.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition"
          >
            Go to Admin Dashboard
          </a>
        </div>
      </main>
    );
  }

  if (installedRedirect) {
    return <InstallComplete redirectUrl={installedRedirect} siteUrl={window.location.origin} />;
  }

  return (
    <main className="min-h-dvh flex items-center justify-center p-4 sm:p-6">
      <div className="max-w-2xl w-full rounded-3xl glass-strong shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-800 flex items-center justify-between bg-slate-900">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
              <Rocket className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-100">Platform Setup Wizard</h1>
              <p className="text-xs text-slate-400">Step {step} of {STEPS.length}</p>
            </div>
          </div>
        </div>

        <div className="px-6 pt-4">
          <BetaNotice />
        </div>

        {/* Stepper */}
        <div className="px-6 py-4 border-b border-slate-800/70 bg-slate-950/40">
          <div className="flex items-center justify-between gap-2">
            {STEPS.map((item) => {
              const isCompleted = item.id < step;
              const isActive = item.id === step;
              return (
                <div key={item.id} aria-current={isActive ? 'step' : undefined} className="flex-1 flex flex-col items-center gap-1.5">
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition ${
                      isActive
                        ? 'bg-blue-600 text-white ring-4 ring-blue-500/20'
                        : isCompleted
                        ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {isCompleted ? <CheckCircle2 className="w-4 h-4" /> : item.id}
                  </div>
                  <span
                    className={`text-[11px] font-medium ${
                      isActive ? 'text-blue-400' : isCompleted ? 'text-emerald-400' : 'text-slate-400'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div ref={bodyRef} className="p-6 sm:p-8">
          {submitError && (
            <div role="alert" className="mb-5 p-3.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-sm">
              {submitError}
            </div>
          )}

          {step === 1 && (
            <>
            <StepHealth
              health={health}
              loading={healthLoading}
              error={healthError}
              onRetry={() => void loadHealth()}
              setupCode={formData.setupCode}
              onSetupCodeChange={(setupCode) => updateForm({ setupCode })}
              setupCodeError={errors.setupCode}
            />
            <StepImportSite setupCode={formData.setupCode} onImported={setInstalledRedirect} />
            </>
          )}
          {step === 2 && (
            <StepDatabase
              formData={formData}
              onChange={updateForm}
              errors={errors}
              experimentalPostgres={Boolean(health?.experimentalPostgres)}
              experimentalMysql={Boolean(health?.experimentalMysql)}
              configuredDatabase={health?.configuredDatabase ?? null}
            />
          )}
          {step === 3 && (
            <StepSiteInfo formData={formData} onChange={updateForm} errors={errors} />
          )}
          {step === 4 && (
            <StepAdminUser formData={formData} onChange={updateForm} errors={errors} onTestMail={handleTestMail} />
          )}
          {step === 5 && (
            <StepBranding formData={formData} onChange={updateForm} errors={errors} telemetryAvailable={Boolean(health?.telemetryAvailable)} />
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-900 flex items-center justify-between">
          <button
            type="button"
            onClick={handleBack}
            disabled={step === 1 || submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-medium text-slate-300 hover:text-slate-50 hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition"
          >
            <ArrowLeft className="w-4 h-4" /> Back
          </button>

          {step < 5 ? (
            <button
              type="button"
              onClick={() => void handleNext()}
              disabled={healthLoading || submitting}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded text-sm font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 transition"
            >
              {submitting ? 'Checking…' : 'Continue'} <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleInstall()}
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded text-sm font-semibold bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50 transition"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Installing...
                </>
              ) : (
                <>
                  <Rocket className="w-4 h-4" /> Complete Installation
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
