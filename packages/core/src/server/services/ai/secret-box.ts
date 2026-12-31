/**
 * @module services/ai/secret-box.ts
 * @description Encrypts secrets stored in the database (the AI provider API key) with AES-256-GCM.
 * The key is derived (HKDF-SHA256) from `MAYO_SECRET_KEY`, which lives in the site's `.env` and never
 * in the database, so a copied database or backup alone does not reveal the secret.
 */

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { getEnvConfig } from '../../config/env.js';
import { ToolError } from './tool-registry.js';

const VERSION = 'v1';
const MIN_SECRET_LENGTH = 32;

export const SECRET_KEY_HELP =
  'Set MAYO_SECRET_KEY in the site .env to a random value of at least 32 characters (for example the output of `node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"`), then restart Mayo. Keep it out of backups and version control; changing it makes stored AI keys unreadable.';

function rawSecret(): string {
  getEnvConfig(); // loads the site .env into process.env
  return (process.env.MAYO_SECRET_KEY ?? '').trim();
}

export function secretKeyConfigured(): boolean {
  return rawSecret().length >= MIN_SECRET_LENGTH;
}

/** The key being rotated away from (`MAYO_SECRET_KEY_PREVIOUS`): still opens old boxes until `mayo secrets:rotate` re-seals them. */
function previousSecret(): string {
  getEnvConfig();
  const prev = (process.env.MAYO_SECRET_KEY_PREVIOUS ?? '').trim();
  return prev.length >= MIN_SECRET_LENGTH ? prev : '';
}

function deriveFrom(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'mayo-secret-box', purpose, 32));
}

/** A purpose names one use (`ai-provider-key`, `plugin-secret:<slug>:<name>`): plain, bounded, no controls. */
function checkPurpose(purpose: string): string {
  if (typeof purpose !== 'string' || !purpose || purpose.length > 200 || /[\u0000-\u001f\u007f]/.test(purpose)) {
    throw new ToolError('SECRET_UNREADABLE', 'The stored secret has an unknown format.', 500);
  }
  return purpose;
}

function derivedKey(purpose: string): Buffer {
  checkPurpose(purpose);
  const secret = rawSecret();
  // Never echo the value: only say what is wrong with it.
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new ToolError('SECRET_KEY_MISSING', `${secret ? 'MAYO_SECRET_KEY is too short.' : 'MAYO_SECRET_KEY is not set.'} ${SECRET_KEY_HELP}`, 503);
  }
  // Each use has its own key, so a box made for one cannot be opened as another.
  return deriveFrom(secret, purpose);
}

/** `v1:<iv>:<tag>:<ciphertext>` (base64url). */
export function encryptSecret(plain: string, purpose = 'ai-provider-key'): string {
  if (typeof plain !== 'string') throw new ToolError('SECRET_UNREADABLE', 'The stored secret has an unknown format.', 500);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivedKey(purpose), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(':');
}

export function decryptSecret(box: string, purpose = 'ai-provider-key'): string {
  checkPurpose(purpose);
  const parts = typeof box === 'string' ? box.split(':') : [];
  const [version, iv, tag, data] = parts;
  // Exactly the shape encryptSecret writes: canonical base64url (Node's decoder silently skips bad
  // characters and padding), a 12-byte IV and a full 16-byte GCM tag (a shorter tag is weaker).
  const canonical = (v: string | undefined): Buffer | null => {
    if (v === undefined || !/^[A-Za-z0-9_-]*$/.test(v)) return null;
    const buf = Buffer.from(v, 'base64url');
    return buf.toString('base64url') === v ? buf : null;
  };
  const ivBuf = canonical(iv);
  const tagBuf = canonical(tag);
  const dataBuf = canonical(data);
  if (parts.length !== 4 || version !== VERSION || !ivBuf || ivBuf.length !== 12 || !tagBuf || tagBuf.length !== 16 || !dataBuf) {
    throw new ToolError('SECRET_UNREADABLE', 'The stored secret has an unknown format.', 500);
  }
  const open = (key: Buffer): string => {
    const decipher = createDecipheriv('aes-256-gcm', key, ivBuf);
    decipher.setAuthTag(tagBuf);
    return Buffer.concat([decipher.update(dataBuf), decipher.final()]).toString('utf8');
  };
  try {
    const current = derivedKey(purpose);
    try {
      return open(current);
    } catch (err) {
      const prev = previousSecret();
      if (!prev) throw err;
      return open(deriveFrom(prev, purpose)); // sealed under the key being rotated away from
    }
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError('SECRET_UNREADABLE', 'The stored secret cannot be decrypted (MAYO_SECRET_KEY changed?). Enter it again.', 500);
  }
}

/** HMAC-SHA256 (hex) with a key of its own: shows that this site wrote the data, not someone with only its database. */
export function signWithSecret(purpose: string, ...parts: Array<string | Buffer>): string {
  const mac = createHmac('sha256', derivedKey(purpose));
  for (const part of parts) mac.update(`${Buffer.byteLength(part)}:`).update(part);
  return mac.digest('hex');
}
