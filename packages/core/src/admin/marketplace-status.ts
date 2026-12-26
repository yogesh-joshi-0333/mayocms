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

/** Tells the admin what is installed and, when a newer release can't run on this Mayo, why it isn't offered. */
export function installStatusText(upd: UpdateStatusInfo | undefined): string {
  if (!upd) return 'Not installed';
  if (upd.incompatible) return `Installed ${upd.installedVersion}. Version ${upd.latestVersion} needs a newer Mayo: ${upd.incompatible}`;
  return upd.updateAvailable ? `Installed ${upd.installedVersion}, update available` : `Installed ${upd.installedVersion}`;
}

/** Why the Install button of a paid item is off, in plain words; empty when it can be pressed. */
export function installBlockedReason(paid: boolean, licensed: boolean, typedKey: string | undefined): string {
  if (!paid || licensed || (typedKey ?? '').trim()) return '';
  return 'Paste your licence key to install. Buy one first if you do not have it.';
}
