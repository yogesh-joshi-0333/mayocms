import { ShieldCheck } from 'lucide-react';

/** The upload scanner is a heuristic (SECURITY.md, "The upload scanner is advisory"); the UI must not promise more. */
export const SCAN_ADVISORY_TEXT =
  'Uploads are scanned for unsafe-looking code, but the scan is a heuristic, not a guarantee. Install only from sources you trust.';

export function ScanAdvisoryNote() {
  return <p className="text-xs text-slate-500 mt-1">{SCAN_ADVISORY_TEXT}</p>;
}

export function ScanCleanBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
      title={SCAN_ADVISORY_TEXT}
    >
      <ShieldCheck className="w-3 h-3" aria-hidden="true" /> No scan warnings
    </span>
  );
}
