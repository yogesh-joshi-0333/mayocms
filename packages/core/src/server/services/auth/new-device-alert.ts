/**
 * New-device sign-in notice (audit #5/#107, opt-in): when a person signs in with a browser name that none of
 * their earlier sign-ins used, they get one email. Off unless NEW_DEVICE_ALERT is "true". Never blocks a sign-in.
 */
import { getEnvConfig } from '../../config/env.js';
import { listAudit } from '../audit/audit-log-service.js';
import { notifyCredentialChange } from './credential-notice.js';
import type { MayoDB } from '../../db/client.js';

/** True when there are earlier sign-ins and none of them used this browser name. */
export function isNewDevice(previousDevices: string[], device: string | undefined): boolean {
  if (!device || previousDevices.length === 0) return false;
  return !previousDevices.includes(device);
}

/** Call BEFORE the new sign-in is written to the audit log. */
export async function alertOnNewDevice(
  db: MayoDB,
  user: { id: string; email: string; displayName: string },
  device: string | undefined,
  ip: string
): Promise<void> {
  if (getEnvConfig().NEW_DEVICE_ALERT !== 'true') return;
  try {
    const earlier = await listAudit(db, { actorId: user.id, action: 'auth.login', newest: true, limit: 50 });
    const seen = earlier.map((e) => (e.details as { device?: unknown } | null)?.device).filter((d): d is string => typeof d === 'string');
    if (isNewDevice(seen, device)) notifyCredentialChange(user, 'new-device', `${ip}, ${device}`);
  } catch {
    // an alert must never stop a sign-in
  }
}
