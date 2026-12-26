/**
 * @module services/content/preview-service.ts
 * @description Signed, short-lived draft preview links: `/__preview?token=<postId>.<exp>.<hmac>`.
 * The HMAC key is generated once and stored privately in site_settings (`preview_secret`).
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { MayoDB } from '../../db/client.js';
import { siteSettings } from '../../db/schema.js';
import { execGet, execRun } from '../../db/async-adapter.js';

export const PREVIEW_TTL_MS = 60 * 60 * 1000;
/** Allowed preview link lifetimes: 15 minutes up to 7 days. */
export const PREVIEW_TTL_MIN_MS = 15 * 60 * 1000;
export const PREVIEW_TTL_MAX_MS = 7 * 24 * 60 * 60 * 1000;

export function clampPreviewTtl(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms)) return PREVIEW_TTL_MS;
  return Math.min(Math.max(Math.floor(ms), PREVIEW_TTL_MIN_MS), PREVIEW_TTL_MAX_MS);
}

async function getPreviewEpoch(db: MayoDB, postId: string): Promise<number> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, `preview_epoch:${postId}`)));
  const n = Number(row?.value ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Revokes every preview link issued so far for one post (new links keep working). Returns the new epoch. */
export async function revokePreviewLinks(db: MayoDB, postId: string): Promise<number> {
  const next = (await getPreviewEpoch(db, postId)) + 1;
  await execRun(
    db
      .insert(siteSettings)
      .values({ key: `preview_epoch:${postId}`, value: String(next), isPublic: false })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: String(next) } })
  );
  return next;
}

export async function getPreviewSecret(db: MayoDB): Promise<string> {
  const row = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'preview_secret')));
  if (row?.value) return row.value;
  const secret = randomBytes(32).toString('hex');
  await execRun(
    db.insert(siteSettings).values({ key: 'preview_secret', value: secret, isPublic: false }).onConflictDoNothing()
  );
  // Another request may have won the insert race; re-read so both use the same key.
  const stored = await execGet(db.select().from(siteSettings).where(eq(siteSettings.key, 'preview_secret')));
  return stored?.value ?? secret;
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export async function createPreviewToken(
  db: MayoDB,
  postId: string,
  now: number = Date.now(),
  ttlMs: number = PREVIEW_TTL_MS
): Promise<string> {
  const exp = now + clampPreviewTtl(ttlMs);
  const payload = `${postId}.${exp}.${await getPreviewEpoch(db, postId)}`;
  return `${payload}.${sign(await getPreviewSecret(db), payload)}`;
}

export type PreviewTokenResult = { status: 'ok'; postId: string } | { status: 'revoked' } | { status: 'invalid' };

/** Like verifyPreviewToken, but tells a revoked link (410) apart from a bad or expired one (404). */
export async function checkPreviewToken(db: MayoDB, token: string, now: number = Date.now()): Promise<PreviewTokenResult> {
  const parts = token.split('.');
  if (parts.length !== 4) return { status: 'invalid' };
  const [postId, expRaw, epochRaw, sig] = parts as [string, string, string, string];
  const exp = Number(expRaw);
  const epoch = Number(epochRaw);
  if (!postId || !Number.isFinite(exp) || exp <= now || !Number.isInteger(epoch)) return { status: 'invalid' };
  const expected = Buffer.from(sign(await getPreviewSecret(db), `${postId}.${expRaw}.${epochRaw}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { status: 'invalid' };
  if (epoch !== (await getPreviewEpoch(db, postId))) return { status: 'revoked' };
  return { status: 'ok', postId };
}

/** Returns the post id for a valid, unexpired, unrevoked token, otherwise null. */
export async function verifyPreviewToken(db: MayoDB, token: string, now: number = Date.now()): Promise<string | null> {
  const r = await checkPreviewToken(db, token, now);
  return r.status === 'ok' ? r.postId : null;
}
