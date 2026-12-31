/**
 * @module maintenance.ts
 * @description Maintenance mode: visitors get a 503 page while an admin works on the site or an update runs.
 * The switch is a small file in data/ so it survives restarts and is shared by every process on the same disk.
 * It is also on by itself while an update or rollback is requested or running (see updater.ts).
 * A planned window can be scheduled ahead (`schedule` in the same file): visitors are turned
 * away only inside the window, and the window removes itself once it has passed. Switching
 * maintenance on or off by hand never cancels a planned window, and the other way round.
 * The owner may name up to 20 addresses (exact IP or CIDR range) that may
 * still see the site while it is on — for example a client's office, so they
 * can check the work. A range that covers everyone is refused: that would
 * quietly turn maintenance mode off for the whole internet.
 *
 * Related: SERVER-TASKS #7, #104
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { readUpdateState } from './updater/updater.js';

export interface MaintenanceSchedule {
  startsAt: string;
  endsAt: string;
  message: string;
  /** True while the window is running now. */
  activeNow: boolean;
}

export interface MaintenanceState {
  /** True when visitors are being turned away, for any reason below. */
  active: boolean;
  /** The admin switched it on. */
  manual: boolean;
  /** An update or rollback is waiting or running. */
  updating: boolean;
  message: string;
  since?: number;
  /** When manual maintenance turns itself off (epoch ms), when a limit was set. */
  endsAt?: number;
  /** Seconds a visitor should wait before trying again (the Retry-After value). */
  retryAfterSeconds: number;
  /** The planned window, or null when none is set (an expired one is dropped). */
  scheduled: MaintenanceSchedule | null;
  /** Addresses that may still see the site while maintenance is on. */
  allowedIps: string[];
}

export const DEFAULT_MAINTENANCE_MESSAGE = 'We are making a few improvements and will be back shortly.';
export const MAX_ALLOWED_IPS = 20;
const MAX_MESSAGE = 300;
const UPDATING = ['update-requested', 'rollback-requested', 'installing', 'rolling-back'];
/** A planned window may last at most a week; longer is a switch left on by mistake, not a plan. */
export const MAX_MAINTENANCE_WINDOW_MS = 7 * 86_400_000;
/** And it may start at most a year ahead, so a mistyped year cannot surprise anyone later. */
export const MAX_MAINTENANCE_AHEAD_MS = 366 * 86_400_000;
const flagFile = (siteDir: string) => join(siteDir, 'data', 'maintenance.json');

interface Flag {
  enabled: boolean;
  message?: string;
  since?: number;
  endsAt?: number;
  schedule?: { startsAt: string; endsAt: string; message?: string };
  allowedIps?: unknown;
}

/** One entry as { version, bits, prefix } or null when it is not a usable address/range. */
function parseEntry(entry: string): { version: 4 | 6; bits: bigint; prefix: number } | null {
  const [addr, prefixRaw, ...rest] = entry.split('/');
  if (rest.length || !addr) return null;
  const version = isIP(addr);
  if (version !== 4 && version !== 6) return null;
  const max = version === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? max : /^\d{1,3}$/.test(prefixRaw) ? Number(prefixRaw) : -1;
  // Prefix 0 covers every address: refuse it rather than disable maintenance for all.
  if (prefix < 1 || prefix > max) return null;
  const bits = ipBits(addr, version);
  return bits === null ? null : { version, bits, prefix };
}

function ipBits(addr: string, version: 4 | 6): bigint | null {
  if (version === 4) {
    const parts = addr.split('.');
    if (parts.length !== 4) return null;
    let bits = 0n;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
      bits = (bits << 8n) | BigInt(Number(part));
    }
    return bits;
  }
  // Expand :: and an embedded IPv4 tail, then read eight 16-bit groups.
  let text = addr.toLowerCase();
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4Tail) {
    const v4 = ipBits(v4Tail[1]!, 4);
    if (v4 === null) return null;
    text = `${text.slice(0, v4Tail.index)}${Number(v4 >> 16n).toString(16)}:${Number(v4 & 0xffffn).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail === undefined ? null : tail ? tail.split(':') : [];
  const groups = tailGroups === null
    ? headGroups
    : [...headGroups, ...Array.from({ length: 8 - headGroups.length - tailGroups.length }, () => '0'), ...tailGroups];
  if (groups.length !== 8) return null;
  let bits = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    bits = (bits << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return bits;
}

/** Validates an owner-supplied list: at most 20 exact addresses or CIDR ranges, duplicates removed. */
export function validateAllowedIps(input: unknown): { ok: true; ips: string[] } | { ok: false; message: string } {
  if (!Array.isArray(input)) return { ok: false, message: 'allowedIps must be a list of IP addresses.' };
  const ips: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string' || !parseEntry(raw.trim())) {
      return { ok: false, message: `"${String(raw).slice(0, 60)}" is not an IP address or range Mayo can use. A range covering everyone (such as 0.0.0.0/0) is not allowed.` };
    }
    const clean = raw.trim();
    if (!ips.includes(clean)) ips.push(clean);
  }
  if (ips.length > MAX_ALLOWED_IPS) return { ok: false, message: `At most ${MAX_ALLOWED_IPS} addresses may skip maintenance mode.` };
  return { ok: true, ips };
}

/** True when `ip` is on the owner's list. An IPv4-mapped IPv6 address matches its IPv4 entry. */
export function isMaintenanceBypassIp(ip: string | undefined, allowedIps: string[]): boolean {
  if (!ip || !allowedIps.length) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  const candidates = mapped ? [ip, mapped[1]!] : [ip];
  for (const candidate of candidates) {
    const version = isIP(candidate);
    if (version !== 4 && version !== 6) continue;
    const bits = ipBits(candidate, version);
    if (bits === null) continue;
    for (const entry of allowedIps) {
      const parsed = parseEntry(entry);
      if (!parsed || parsed.version !== version) continue;
      const shift = BigInt((version === 4 ? 32 : 128) - parsed.prefix);
      if (bits >> shift === parsed.bits >> shift) return true;
    }
  }
  return false;
}

export const MAX_MAINTENANCE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RETRY_AFTER_SECONDS = 120;

const cleanMessage = (message: string | undefined): string =>
  (message ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_MESSAGE);

function readFlag(siteDir: string): Flag {
  try {
    const raw = JSON.parse(readFileSync(flagFile(siteDir), 'utf8')) as Flag;
    if (!raw || typeof raw !== 'object') return { enabled: false };
    return { ...raw, enabled: raw.enabled === true };
  } catch {
    return { enabled: false };
  }
}

/** Only entries that still validate are honoured; a corrupt list lets nobody extra in. */
function flagAllowedIps(flag: Flag): string[] {
  if (!Array.isArray(flag.allowedIps)) return [];
  return flag.allowedIps.filter((e): e is string => typeof e === 'string' && parseEntry(e) !== null).slice(0, MAX_ALLOWED_IPS);
}

function writeFlag(siteDir: string, flag: Flag): void {
  mkdirSync(join(siteDir, 'data'), { recursive: true });
  const tmp = `${flagFile(siteDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(flag), { mode: 0o600 });
  renameSync(tmp, flagFile(siteDir));
}

function liveSchedule(flag: Flag, nowMs: number): MaintenanceSchedule | null {
  const sch = flag.schedule;
  if (!sch) return null;
  const starts = Date.parse(sch.startsAt);
  const ends = Date.parse(sch.endsAt);
  if (!Number.isFinite(starts) || !Number.isFinite(ends) || ends <= starts || ends <= nowMs) return null;
  return { startsAt: sch.startsAt, endsAt: sch.endsAt, message: cleanMessage(sch.message), activeNow: starts <= nowMs && nowMs < ends };
}

export class MaintenanceScheduleError extends Error {
  code = 'MAINTENANCE_SCHEDULE_INVALID';
}

export function getMaintenanceState(siteDir: string, nowArg: number | (() => number) = Date.now): MaintenanceState {
  const flag = readFlag(siteDir);
  const nowMs = typeof nowArg === 'function' ? nowArg() : nowArg;
  const scheduled = liveSchedule(flag, nowMs);
  if (flag.schedule && !scheduled) {
    try {
      const { schedule: _drop, ...rest } = flag;
      writeFlag(siteDir, rest);
    } catch { /* a read-only disk must not break the visitor check */ }
  }
  const updating = UPDATING.includes(readUpdateState(siteDir).status);
  const manual = flag.enabled && !(typeof flag.endsAt === 'number' && flag.endsAt <= nowMs);
  const endsAt = manual && typeof flag.endsAt === 'number' ? flag.endsAt : undefined;
  const inWindow = scheduled?.activeNow === true;
  const retryAfterSeconds = endsAt
    ? Math.min(86_400, Math.max(30, Math.ceil((endsAt - nowMs) / 1000)))
    : inWindow && scheduled
      ? Math.min(86_400, Math.max(30, Math.ceil((Date.parse(scheduled.endsAt) - nowMs) / 1000)))
      : DEFAULT_RETRY_AFTER_SECONDS;
  return {
    active: manual || updating || inWindow,
    manual,
    updating,
    message: (inWindow && scheduled?.message ? scheduled.message : (typeof flag.message === 'string' ? flag.message : '').trim()) || DEFAULT_MAINTENANCE_MESSAGE,
    ...(manual && typeof flag.since === 'number' ? { since: flag.since } : {}),
    ...(endsAt ? { endsAt } : {}),
    retryAfterSeconds,
    scheduled,
    allowedIps: manual || inWindow ? flagAllowedIps(flag) : [],
  };
}

export function setMaintenance(
  siteDir: string,
  enabled: boolean,
  message?: string,
  now: () => number = Date.now,
  endsAtOrAllowedIps?: number | string[],
  allowedIpsArg?: string[],
): MaintenanceState {
  const endsAt = typeof endsAtOrAllowedIps === 'number' ? endsAtOrAllowedIps : undefined;
  const allowedIps = Array.isArray(endsAtOrAllowedIps) ? endsAtOrAllowedIps : allowedIpsArg;
  const prev = readFlag(siteDir);
  if (!enabled) {
    // Switching off by hand never cancels a planned window.
    if (prev.schedule && liveSchedule(prev, now())) {
      writeFlag(siteDir, { enabled: false, schedule: prev.schedule, allowedIps: prev.allowedIps });
    } else {
      rmSync(flagFile(siteDir), { force: true });
    }
    return getMaintenanceState(siteDir, now);
  }
  if (endsAt !== undefined && (endsAt <= now() || endsAt - now() > MAX_MAINTENANCE_MS)) {
    throw new RangeError('Maintenance end time must be in the future and at most a week away.');
  }
  const clean = cleanMessage(message);
  const keep = allowedIps === undefined ? flagAllowedIps(prev) : validateAllowedIps(allowedIps).ok
    ? (validateAllowedIps(allowedIps) as { ok: true; ips: string[] }).ips
    : [];
  writeFlag(siteDir, { enabled: true, message: clean, since: now(), ...(endsAt ? { endsAt } : {}), ...(prev.schedule ? { schedule: prev.schedule } : {}), allowedIps: keep });
  return getMaintenanceState(siteDir, now);
}

export function setMaintenanceSchedule(
  siteDir: string,
  input: { startsAt: string; endsAt: string; message?: string },
  now: () => number = Date.now,
): MaintenanceState {
  const starts = Date.parse(input.startsAt);
  const ends = Date.parse(input.endsAt);
  const nowMs = now();
  if (!Number.isFinite(starts) || !Number.isFinite(ends)) throw new MaintenanceScheduleError('Give the planned window a real start and end date and time.');
  if (ends <= starts) throw new MaintenanceScheduleError('The planned window must end after it starts.');
  if (ends <= nowMs) throw new MaintenanceScheduleError('The planned window is already over.');
  if (ends - starts > MAX_MAINTENANCE_WINDOW_MS) throw new MaintenanceScheduleError('A planned maintenance window may last at most a week.');
  if (starts - nowMs > MAX_MAINTENANCE_AHEAD_MS) throw new MaintenanceScheduleError('A planned maintenance window may start at most a year ahead.');
  const prev = readFlag(siteDir);
  writeFlag(siteDir, { ...prev, schedule: { startsAt: new Date(starts).toISOString(), endsAt: new Date(ends).toISOString(), message: cleanMessage(input.message) } });
  return getMaintenanceState(siteDir, now);
}

export function clearMaintenanceSchedule(siteDir: string, now: () => number = Date.now): MaintenanceState {
  const prev = readFlag(siteDir);
  const { schedule: _drop, ...rest } = prev;
  if (!rest.enabled && !rest.message && !rest.since) rmSync(flagFile(siteDir), { force: true });
  else writeFlag(siteDir, rest);
  return getMaintenanceState(siteDir, now);
}
