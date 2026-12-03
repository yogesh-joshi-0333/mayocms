/**
 * @module services/system/telemetry.ts
 * @description Opt-in anonymous install telemetry (M8). Off by default; `MAYO_TELEMETRY=off` forces it off.
 * Sends a coarse, anonymous payload at most once a week from the lease-holding server.
 * Never sends URLs, hostnames, emails, names, titles, plugin/theme names or content.
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { count, eq, inArray } from 'drizzle-orm';
import { getDatabase, schemaFor, type MayoDB } from '../../db/client.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { getEnvConfig } from '../../config/env.js';
import { getSiteDir } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { getLocaleConfig } from '../content/i18n-service.js';
import { sqlFor } from '../schema/model-service.js';
import { getActiveThemeSlug, listInstalledThemes } from '../themes/theme-service.js';
import { getMayoVersion } from './system-info.js';

const telemetryLogger = createLogger();

export const TELEMETRY_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 5_000;
const KEYS = { enabled: 'telemetry_enabled', installId: 'telemetry_install_id', lastSent: 'telemetry_last_sent' } as const;

export type CountBucket = '0' | '1-10' | '11-100' | '101-1000' | '1000+';

export interface TelemetryPayload {
  schema: 1;
  installId: string;
  mayoVersion: string;
  nodeMajor: number;
  os: 'win32' | 'darwin' | 'linux' | 'other';
  database: 'sqlite' | 'postgres' | 'mysql';
  multiServer: boolean;
  counts: { posts: CountBucket; users: CountBucket; plugins: CountBucket; models: CountBucket };
  themeType: 'default' | 'astro' | 'html';
  features: { members: boolean; multilingual: boolean; s3: boolean };
}

export interface TelemetryState {
  enabled: boolean;
  forcedOff: boolean;
  installId: string | null;
  lastSentAt: string | null;
  endpoint: string;
}

export function bucket(n: number): CountBucket {
  if (n <= 0) return '0';
  if (n <= 10) return '1-10';
  if (n <= 100) return '11-100';
  if (n <= 1000) return '101-1000';
  return '1000+';
}

export function telemetryForcedOff(): boolean {
  return ['off', 'false', '0'].includes(getEnvConfig().MAYO_TELEMETRY.toLowerCase());
}

async function readKeys(db: MayoDB): Promise<Record<string, string>> {
  const { siteSettings } = schemaFor(db);
  const rows = await execAll(db.select().from(siteSettings).where(inArray(siteSettings.key, Object.values(KEYS))));
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

async function writeKey(db: MayoDB, key: string, value: string): Promise<void> {
  const { siteSettings } = schemaFor(db);
  const updatedAt = new Date().toISOString();
  // Private (isPublic false): never returned by the public settings API.
  await execRun(db.insert(siteSettings).values({ key, value, isPublic: false, updatedAt })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value, isPublic: false, updatedAt } }));
}

export async function getTelemetryState(db: MayoDB): Promise<TelemetryState> {
  const map = await readKeys(db);
  const forcedOff = telemetryForcedOff();
  return {
    enabled: !forcedOff && map[KEYS.enabled] === 'true' && Boolean(map[KEYS.installId]),
    forcedOff,
    installId: map[KEYS.installId] || null,
    lastSentAt: map[KEYS.lastSent] || null,
    endpoint: getEnvConfig().MAYO_TELEMETRY_URL,
  };
}

/** Opting in creates a random install id (kept, or replaced with `resetId`); opting out deletes it. */
export async function setTelemetryEnabled(db: MayoDB, enabled: boolean, opts: { resetId?: boolean } = {}): Promise<TelemetryState> {
  const on = enabled && !telemetryForcedOff();
  const current = await readKeys(db);
  await writeKey(db, KEYS.enabled, String(on));
  if (!on) {
    await writeKey(db, KEYS.installId, '');
    await writeKey(db, KEYS.lastSent, '');
  } else if (opts.resetId || !current[KEYS.installId]) {
    await writeKey(db, KEYS.installId, randomUUID());
  }
  return getTelemetryState(db);
}

function getConnection() {
  return getDatabase(process.env.DATABASE_PATH ?? join(getSiteDir(), 'data', 'mayo.db'));
}

export async function buildTelemetryPayload(db: MayoDB, installId: string): Promise<TelemetryPayload> {
  const s = schemaFor(db);
  const conn = getConnection();
  const env = getEnvConfig();
  const countOf = async (table: typeof s.posts | typeof s.users | typeof s.plugins) =>
    Number((await execGet(db.select({ c: count() }).from(table)))?.c ?? 0);

  let models = 0;
  try {
    const rows = await sqlFor(conn).all('SELECT COUNT(*) AS c FROM mayo_models');
    models = Number(rows[0]?.c ?? 0);
  } catch {
    // Table is created on first Model Builder use.
  }

  let themeType: TelemetryPayload['themeType'] = 'default';
  try {
    const slug = await getActiveThemeSlug(db);
    if (slug !== 'default') {
      const theme = (await listInstalledThemes(db)).find((t) => t.isActive);
      themeType = theme?.type === 'astro' || theme?.type === 'astro-ssr' ? 'astro' : 'html';
    }
  } catch {
    // Keep 'default'.
  }

  const membersRow = await execGet(db.select().from(s.siteSettings).where(eq(s.siteSettings.key, 'registration_open')));
  const platform = process.platform;

  return {
    schema: 1,
    installId,
    mayoVersion: getMayoVersion(),
    nodeMajor: Number(process.versions.node.split('.')[0]),
    os: platform === 'win32' || platform === 'darwin' || platform === 'linux' ? platform : 'other',
    database: conn.dialect,
    multiServer: env.MAYO_SHARED_STATE === 'db',
    counts: {
      posts: bucket(await countOf(s.posts)),
      users: bucket(await countOf(s.users)),
      plugins: bucket(await countOf(s.plugins)),
      models: bucket(models),
    },
    themeType,
    features: {
      members: membersRow?.value === 'true',
      multilingual: (await getLocaleConfig(db)).supportedLocales.length > 1,
      s3: env.STORAGE_PROVIDER === 's3',
    },
  };
}

/**
 * Sends the payload when telemetry is on and the last attempt is a week old. The attempt is recorded
 * before sending, so a failing endpoint is tried again next week, not every cycle. Never throws.
 * Callers run it on the lease holder only.
 */
export async function maybeSendTelemetry(
  db: MayoDB,
  opts: { now?: number; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  try {
    const now = opts.now ?? Date.now();
    const state = await getTelemetryState(db);
    if (!state.enabled || !state.installId) return false;
    if (state.lastSentAt && now - Date.parse(state.lastSentAt) < TELEMETRY_INTERVAL_MS) return false;

    await writeKey(db, KEYS.lastSent, new Date(now).toISOString());
    const payload = await buildTelemetryPayload(db, state.installId);
    const res = await (opts.fetchImpl ?? fetch)(state.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    telemetryLogger.debug({ status: res.status }, 'Telemetry sent');
    return res.ok;
  } catch (err) {
    telemetryLogger.debug({ err: (err as Error).message }, 'Telemetry not sent');
    return false;
  }
}
