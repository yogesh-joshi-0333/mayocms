/**
 * @module services/content/post-password.ts
 * @description Password-protected posts (visibility `password`). The password is stored as an argon2id hash on the post.
 * A correct password sets a signed, per-post, 24 h unlock cookie (`mayo_pw_<postId>`); the signature covers the post id,
 * the expiry and a fingerprint of the current hash, so changing the password locks every earlier unlock.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { getPreviewSecret } from './preview-service.js';
import type { MayoDB } from '../../db/client.js';

export const POST_UNLOCK_TTL_MS = 24 * 60 * 60 * 1000;
export const POST_UNLOCK_COOKIE_PREFIX = 'mayo_pw_';
export const POST_PASSWORD_MIN = 4;
export const POST_PASSWORD_MAX = 200;
/** Tries per client and post in the window; the next one is 429. */
export const POST_UNLOCK_MAX_TRIES = 5;
export const POST_UNLOCK_WINDOW_MS = 15 * 60 * 1000;

export const postUnlockCookieName = (postId: string): string => `${POST_UNLOCK_COOKIE_PREFIX}${postId}`;

export async function hashPostPassword(plain: string): Promise<string> {
  return hashPassword(plain);
}

export async function checkPostPassword(hash: string | null | undefined, plain: string): Promise<boolean> {
  if (!hash) return false;
  return verifyPassword(hash, plain);
}

const fingerprint = (hash: string): string => createHash('sha256').update(hash).digest('hex').slice(0, 16);
const sign = (secret: string, payload: string): string => createHmac('sha256', secret).update(payload).digest('base64url');

/** The cookie value that unlocks one post for 24 h. */
export async function createPostUnlockToken(db: MayoDB, postId: string, hash: string, now: number = Date.now()): Promise<string> {
  const exp = now + POST_UNLOCK_TTL_MS;
  return `${exp}.${sign(await getPreviewSecret(db), `${postId}.${exp}.${fingerprint(hash)}`)}`;
}

export async function verifyPostUnlockToken(
  db: MayoDB,
  postId: string,
  hash: string | null | undefined,
  token: string | undefined,
  now: number = Date.now()
): Promise<boolean> {
  if (!hash || !token) return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const exp = Number(token.slice(0, dot));
  if (!Number.isFinite(exp) || exp < now) return false;
  const expected = sign(await getPreviewSecret(db), `${postId}.${exp}.${fingerprint(hash)}`);
  const a = Buffer.from(expected);
  const b = Buffer.from(token.slice(dot + 1));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Of these password-protected posts, the ids the cookies in `cookies` unlock. */
export async function unlockedPostIds(
  db: MayoDB,
  rows: Array<{ id: string; visibility?: string | null; postPasswordHash?: string | null }>,
  cookies: Record<string, string | undefined> | undefined
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!cookies) return out;
  for (const r of rows) {
    if (r.visibility !== 'password') continue;
    if (await verifyPostUnlockToken(db, r.id, r.postPasswordHash, cookies[postUnlockCookieName(r.id)])) out.add(r.id);
  }
  return out;
}
