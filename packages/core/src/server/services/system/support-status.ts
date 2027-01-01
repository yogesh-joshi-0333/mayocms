/**
 * @module services/system/support-status.ts
 * @description Which Mayo release lines still get security fixes, and whether
 * the running version is end of life (task 197). The policy is on the docs
 * site (reference/versions-and-support): the newest 0.x minor gets bug and
 * security fixes, the previous one security fixes for 3 months after the next
 * minor is released, older ones none. The dates themselves live in the table
 * below — one row per released line, `securityUntil: null` for the newest —
 * and the release checklist updates it at every release. Keeping the table in
 * the code means the admin EOL banner works offline and never waits on the
 * update check. An EOL version keeps running; Mayo never switches a site off
 * because its version is old.
 */

export interface ReleaseLine {
  /** `MAJOR.MINOR`, e.g. `0.2`. */
  line: string;
  /** Last day (`YYYY-MM-DD`) security fixes are made for this line, or null while it is the newest. */
  securityUntil: string | null;
}

/**
 * Released lines and their security-fix end dates. No release has been
 * published yet, so the table is empty and nothing is end of life; the first
 * release adds its row here (see docs/release-checklist.md).
 */
export const RELEASE_LINES: ReleaseLine[] = [];

export interface SupportStatus {
  line: string;
  /** True when this version no longer gets any fixes, including security fixes. */
  eol: boolean;
  securityUntil: string | null;
}

export function supportStatus(
  version: string,
  today: Date = new Date(),
  lines: ReleaseLine[] = RELEASE_LINES,
): SupportStatus {
  const match = /^v?(\d+)\.(\d+)(?:\.|$)/.exec(version.trim());
  const line = match ? `${match[1]}.${match[2]}` : version;
  const entry = lines.find((l) => l.line === line);
  // A damaged end date in the table must not switch the EOL banner on.
  const until = entry?.securityUntil;
  const untilValid = until != null && /^\d{4}-\d{2}-\d{2}$/.test(until)
    && !Number.isNaN(Date.parse(`${until}T00:00:00Z`))
    && new Date(`${until}T00:00:00Z`).toISOString().slice(0, 10) === until;
  if (!entry || until == null || !untilValid) {
    return { line, eol: false, securityUntil: entry?.securityUntil ?? null };
  }
  const todayIso = today.toISOString().slice(0, 10);
  return { line, eol: todayIso > until, securityUntil: until };
}
