/**
 * @module services/marketplace/revocations.ts
 * @description Signed revocation list (emergency takedown). The catalogue may carry
 * `revocations` + `revocationsSignature` + `revocationsKeyId`. The signature is Ed25519 over the sorted-key JSON of
 * `{ issuedAt, revocations }` and must verify against a trusted marketplace key, or the whole list is ignored.
 * A daily job deactivates every installed plugin that matches an entry and leaves an admin notice.
 */

import { createPrivateKey, sign, verify } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { plugins, siteSettings, backgroundJobs } from '../../db/schema.js';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { getEnvConfig } from '../../config/env.js';
import { deactivatePluginRuntime } from '../plugins/plugin-loader.js';
import { publicRouteCache } from '../cache/route-cache.js';
import { announcePackageChange } from '../shared/kept-folders.js';
import { stripAllTags } from '../content/html-sanitizer.js';
import { fetchCatalogDocument } from './marketplace-service.js';
import { catalogEntryBytes, getTrustedMarketplaceKeys } from './package-signing.js';

import { enqueueJob } from '../jobs/job-queue.js';
export const RevocationSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  kind: z.enum(['plugin', 'theme']).default('plugin'),
  /** Revoked versions; empty or missing revokes every version. */
  versions: z.array(z.string().max(30)).max(200).optional().default([]),
  reason: z.string().max(200).default('Withdrawn by the marketplace for a security or policy reason.'),
});
export type Revocation = z.infer<typeof RevocationSchema>;

const ListSchema = z.object({
  issuedAt: z.string().max(40),
  revocations: z.array(RevocationSchema).max(5000),
});

/** Signs a revocation list (used by the marketplace operator and tests). */
export function signRevocationList(list: { issuedAt: string; revocations: Array<Record<string, unknown>> }, privateKeyPem: string): string {
  return sign(null, catalogEntryBytes(list as unknown as Record<string, unknown>), createPrivateKey(privateKeyPem)).toString('base64');
}

/** The verified revocations in a raw catalogue document, or [] when absent, malformed or not signed by a trusted key. */
export function verifiedRevocations(raw: Record<string, unknown>, registryUrl: string): Revocation[] {
  return verifiedRevocationList(raw, registryUrl)?.revocations ?? [];
}

/**
 * The verified list with its issue time, or null when absent, malformed or not signed by a trusted
 * key. An empty signed list is a real answer ("nothing is withdrawn any more") and must clear the
 * saved one, which [] alone cannot tell apart from "no list published".
 */
export function verifiedRevocationList(
  raw: Record<string, unknown>,
  registryUrl: string,
): { revocations: Revocation[]; issuedAt: string } | null {
  const sig = raw.revocationsSignature;
  const keyId = raw.revocationsKeyId;
  if (typeof sig !== 'string' || typeof keyId !== 'string') return null;
  const parsed = ListSchema.safeParse({ issuedAt: raw.revocationsIssuedAt, revocations: raw.revocations });
  if (!parsed.success || Number.isNaN(Date.parse(parsed.data.issuedAt))) return null;
  const key = getTrustedMarketplaceKeys(getEnvConfig().MAYO_MARKETPLACE_KEYS, registryUrl).get(keyId);
  // Verify the bytes as published, before schema defaults are filled in.
  const bytes = catalogEntryBytes({ issuedAt: raw.revocationsIssuedAt, revocations: raw.revocations });
  const sigBuf = Buffer.from(sig, 'base64');
  if (!key || sigBuf.length !== 64 || !verify(null, bytes, key, sigBuf)) return null;
  return { revocations: parsed.data.revocations, issuedAt: parsed.data.issuedAt };
}

/** Deactivates installed plugins matching a revocation and records a notice. Returns the slugs it switched off. */
export async function applyRevocations(db: MayoDB, revocations: Revocation[], issuedAt?: string): Promise<string[]> {
  // An empty list with an issue time is the marketplace lifting every withdrawal: save it, so a
  // package that was switched off can be switched on again. Without one it means "no list".
  if (revocations.length === 0 && issuedAt === undefined) return [];
  if (issuedAt !== undefined && !(await isNewerThanSaved(db, issuedAt))) return [];
  await saveRevocations(db, revocations, issuedAt);
  const installed = await execAll(db.select().from(plugins).where(eq(plugins.isActive, true)));
  const done: string[] = [];
  for (const row of installed) {
    const hit = revocations.find((r) => r.kind === 'plugin' && r.slug === row.slug && (r.versions.length === 0 || r.versions.includes(row.version)));
    if (!hit) continue;
    await execRun(db.update(plugins).set({ isActive: false }).where(eq(plugins.slug, row.slug)));
    await deactivatePluginRuntime(row.slug).catch(() => undefined);
    await addNotice(db, row.slug, `${row.slug} was deactivated: revoked by the marketplace. ${stripAllTags(hit.reason)}`);
    done.push(row.slug);
  }
  if (done.length > 0) {
    // Cached pages still hold the withdrawn plugin's output (as for a revoked theme below).
    publicRouteCache.invalidateAll();
    await announcePackageChange();
  }
  await switchOffRevokedTheme(db, revocations);
  return done;
}

/** A withdrawn theme that is live is replaced by the default theme, with a notice. */
async function switchOffRevokedTheme(db: MayoDB, revocations: Revocation[]): Promise<void> {
  const themes = revocations.filter((r) => r.kind === 'theme');
  if (themes.length === 0) return;
  const live = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'active_theme')));
  if (!live || live.value === 'default') return;
  const { listInstalledThemes } = await import('../themes/theme-service.js');
  const installed = (await listInstalledThemes(db).catch(() => [])).find((t) => t.slug === live.value);
  const hit = themes.find((r) => r.slug === live.value && (r.versions.length === 0 || (installed !== undefined && r.versions.includes(installed.version))));
  if (!hit) return;
  const nowIso = new Date().toISOString();
  for (const [key, value, isPublic] of [['active_theme', 'default', true], ['active_theme_build', '', false]] as const) {
    await execRun(
      db.insert(siteSettings).values({ key, value, isPublic, updatedAt: nowIso })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } }),
    );
  }
  publicRouteCache.invalidateAll();
  await addNotice(db, hit.slug, `The theme ${hit.slug} was replaced by the default theme: revoked by the marketplace. ${stripAllTags(hit.reason)}`);
}

const REVOCATIONS_KEY = 'marketplace_revocations';
const REVOCATIONS_ISSUED_KEY = 'marketplace_revocations_issued_at';

/** A signed list that is older than the saved one is a replay and must not replace it. */
async function isNewerThanSaved(db: MayoDB, issuedAt: string): Promise<boolean> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, REVOCATIONS_ISSUED_KEY)));
  if (!row) return true;
  const saved = Date.parse(row.value);
  const incoming = Date.parse(issuedAt);
  if (Number.isNaN(incoming)) return false;
  return Number.isNaN(saved) || incoming >= saved;
}

/** Keeps the latest verified list, so a withdrawn plugin cannot be switched on again by hand. */
async function saveRevocations(db: MayoDB, revocations: Revocation[], issuedAt?: string): Promise<void> {
  const value = JSON.stringify(revocations);
  const nowIso = new Date().toISOString();
  if (issuedAt !== undefined) {
    await execRun(
      db.insert(siteSettings).values({ key: REVOCATIONS_ISSUED_KEY, value: issuedAt, isPublic: false, updatedAt: nowIso })
        .onConflictDoUpdate({ target: siteSettings.key, set: { value: issuedAt, updatedAt: nowIso } }),
    );
  }
  await execRun(
    db.insert(siteSettings).values({ key: REVOCATIONS_KEY, value, isPublic: false, updatedAt: nowIso })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } }),
  );
}

/** The saved revocation that covers this plugin (or theme) version, or null. */
export async function findRevocation(db: MayoDB, slug: string, version: string, kind: 'plugin' | 'theme' = 'plugin'): Promise<Revocation | null> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, REVOCATIONS_KEY)));
  if (!row) return null;
  const list = ListSchema.shape.revocations.safeParse(JSON.parse(row.value));
  if (!list.success) return null;
  return list.data.find((r) => r.kind === kind && r.slug === slug && (r.versions.length === 0 || r.versions.includes(version))) ?? null;
}

async function addNotice(db: MayoDB, slug: string, message: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'plugin_notices')));
  const notices = existing ? (JSON.parse(existing.value) as Array<Record<string, unknown>>) : [];
  notices.push({ slug, message, createdAt: nowIso });
  const value = JSON.stringify(notices.slice(-20));
  await execRun(
    db.insert(siteSettings).values({ key: 'plugin_notices', value, isPublic: false, updatedAt: nowIso })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value, updatedAt: nowIso } }),
  );
}

/** Fetches the catalogue, verifies its revocation list and applies it. An unreachable catalogue changes nothing. */
export async function runRevocationCheck(db: MayoDB, options: { registryUrl?: string; fetchFn?: typeof fetch } = {}): Promise<string[]> {
  let doc;
  try {
    doc = await fetchCatalogDocument(options);
  } catch {
    return [];
  }
  const list = verifiedRevocationList(doc.raw, doc.registryUrl);
  if (!list) return [];
  return applyRevocations(db, list.revocations, list.issuedAt);
}

export const REVOCATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

export async function scheduleNextRevocationJob(db: MayoDB, runAtMs: number = Date.now() + REVOCATION_INTERVAL_MS): Promise<void> {
  const pending = await execGet(
    db.select({ id: backgroundJobs.id }).from(backgroundJobs)
      .where(and(eq(backgroundJobs.type, 'marketplace:revocations'), eq(backgroundJobs.status, 'pending'))),
  );
  if (pending) return;
  await enqueueJob(db, { type: 'marketplace:revocations', uniqueKey: 'marketplace:revocations', runAt: new Date(runAtMs).toISOString() });
}

/** Saved-list state for `mayo doctor`: how many withdrawals are in force and how old the list is. */
export async function revocationStatus(
  db: MayoDB,
  now: Date = new Date(),
): Promise<{ count: number; issuedAt: string | null; ageDays: number | null; stale: boolean }> {
  const [listRow, issuedRow] = await Promise.all([
    execGet(db.select().from(siteSettings).where(eq(siteSettings.key, REVOCATIONS_KEY))),
    execGet(db.select().from(siteSettings).where(eq(siteSettings.key, REVOCATIONS_ISSUED_KEY))),
  ]);
  let count = 0;
  if (listRow) {
    const parsed = ListSchema.shape.revocations.safeParse(JSON.parse(listRow.value));
    if (parsed.success) count = parsed.data.length;
  }
  const issuedAt = issuedRow?.value ?? null;
  const issuedMs = issuedAt ? Date.parse(issuedAt) : NaN;
  const ageDays = Number.isNaN(issuedMs) ? null : Math.max(0, Math.floor((now.getTime() - issuedMs) / 86_400_000));
  // The check job runs daily; a week without a newer list means it is not reaching the catalogue.
  return { count, issuedAt, ageDays, stale: ageDays === null || ageDays > 7 };
}
