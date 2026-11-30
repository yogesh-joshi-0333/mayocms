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

async function getPreviewSecret(db: MayoDB): Promise<string> {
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

export async function createPreviewToken(db: MayoDB, postId: string, now: number = Date.now()): Promise<string> {
  const exp = now + PREVIEW_TTL_MS;
  const payload = `${postId}.${exp}`;
  return `${payload}.${sign(await getPreviewSecret(db), payload)}`;
}

/** Returns the post id for a valid, unexpired token, otherwise null. */
export async function verifyPreviewToken(db: MayoDB, token: string, now: number = Date.now()): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [postId, expRaw, sig] = parts as [string, string, string];
  const exp = Number(expRaw);
  if (!postId || !Number.isFinite(exp) || exp <= now) return null;
  const expected = Buffer.from(sign(await getPreviewSecret(db), `${postId}.${expRaw}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return postId;
}
