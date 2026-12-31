/**
 * @description The one-line install status shown on a Marketplace card.
 */

export interface UpdateStatusInfo {
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  /** Set by the server when a newer release exists but needs a newer Mayo. */
  incompatible?: string;
}

/** Server text shown on one line: no control/invisible characters, bounded length. */
function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return [...value.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, max)
    .join('');
}

/** Tells the admin what is installed and, when a newer release can't run on this Mayo, why it isn't offered. */
export function installStatusText(upd: UpdateStatusInfo | undefined): string {
  const installed = oneLine(upd?.installedVersion, 40);
  if (!upd || !installed) return 'Not installed';
  const incompatible = oneLine(upd.incompatible, 200);
  if (incompatible) return `Installed ${installed}. Version ${oneLine(upd.latestVersion, 40) || 'newer'} needs a newer Mayo: ${incompatible}`;
  return upd.updateAvailable ? `Installed ${installed}, update available` : `Installed ${installed}`;
}

/** Why the Install button of a paid item is off, in plain words; empty when it can be pressed. */
export function installBlockedReason(paid: boolean, licensed: boolean, typedKey: string | undefined): string {
  if (!paid || licensed || oneLine(typedKey, 500)) return '';
  return 'Paste your licence key to install. Buy one first if you do not have it.';
}
