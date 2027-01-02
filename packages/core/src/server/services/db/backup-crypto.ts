/**
 * @module services/db/backup-crypto.ts
 * @description Passphrase lock for backup files: AES-256-GCM in 1 MiB chunks, key from scrypt.
 * Memory stays at about one chunk whatever the file size. A wrong passphrase is found from
 * the first chunk, before anything is written; a changed, cut or reordered file is refused.
 *
 * File layout: "MAYOENC1" | salt(16) | iv prefix(4) | chunks.
 * Chunk: length(4, top bit = last chunk) | ciphertext | tag(16). The first chunk holds a fixed
 * check text. Chunk IV = iv prefix + chunk number; the header and the last-chunk flag are authenticated.
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt, type ScryptOptions } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { openSync, readSync, closeSync } from 'node:fs';

const MAGIC = Buffer.from('MAYOENC1', 'ascii');
const SALT_LEN = 16;
const PREFIX_LEN = 4;
const HEADER_LEN = MAGIC.length + SALT_LEN + PREFIX_LEN;
const TAG_LEN = 16;
const CHUNK = 1024 * 1024;
const LAST_FLAG = 0x80000000;
const CHECK_TEXT = Buffer.from('mayo-backup-check-v1', 'ascii');
const MIN_PASSPHRASE = 8;

export type BackupCryptoCode = 'EMPTY_PASSPHRASE' | 'NOT_ENCRYPTED' | 'WRONG_PASSPHRASE' | 'CORRUPT';

export class BackupCryptoError extends Error {
  constructor(public readonly code: BackupCryptoCode, message: string) {
    super(message);
    this.name = 'BackupCryptoError';
  }
}

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  const opts: ScryptOptions = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
  return new Promise((resolve, reject) => {
    scrypt(passphrase.normalize('NFKC'), salt, 32, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function chunkIv(prefix: Buffer, index: number): Buffer {
  const iv = Buffer.alloc(12);
  prefix.copy(iv, 0);
  iv.writeBigUInt64BE(BigInt(index), PREFIX_LEN);
  return iv;
}

function aad(header: Buffer, last: boolean): Buffer {
  return Buffer.concat([header, Buffer.from([last ? 1 : 0])]);
}

function sealChunk(key: Buffer, header: Buffer, index: number, last: boolean, data: Buffer): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, chunkIv(header.subarray(HEADER_LEN - PREFIX_LEN), index));
  cipher.setAAD(aad(header, last));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE((body.length | (last ? LAST_FLAG : 0)) >>> 0);
  return Buffer.concat([len, body, cipher.getAuthTag()]);
}

/** True when the file starts with the encrypted-backup marker. */
export function isEncryptedBackupFile(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(MAGIC.length);
    return readSync(fd, buf, 0, MAGIC.length, 0) === MAGIC.length && buf.equals(MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function encryptBackupFile(src: string, dest: string, passphrase: string): Promise<void> {
  if (passphrase.length < MIN_PASSPHRASE) {
    throw new BackupCryptoError('EMPTY_PASSPHRASE', `The backup passphrase needs at least ${MIN_PASSPHRASE} characters.`);
  }
  const salt = randomBytes(SALT_LEN);
  const header = Buffer.concat([MAGIC, salt, randomBytes(PREFIX_LEN)]);
  const key = await deriveKey(passphrase, salt);
  const tmp = `${dest}.part`;
  const input = await open(src, 'r');
  const output = await open(tmp, 'w', 0o600);
  try {
    await output.write(header);
    await output.write(sealChunk(key, header, 0, false, CHECK_TEXT));
    const buf = Buffer.alloc(CHUNK);
    let index = 1;
    let { bytesRead } = await input.read(buf, 0, CHUNK, null);
    for (;;) {
      // Read ahead so the real last chunk (also an empty one) carries the flag.
      let filled = bytesRead;
      while (filled < CHUNK && bytesRead > 0) {
        const r = await input.read(buf, filled, CHUNK - filled, null);
        if (r.bytesRead === 0) break;
        filled += r.bytesRead;
      }
      const cur = Buffer.from(buf.subarray(0, filled));
      const next = filled === CHUNK ? await input.read(buf, 0, CHUNK, null) : { bytesRead: 0 };
      const last = next.bytesRead === 0;
      await output.write(sealChunk(key, header, index++, last, cur));
      if (last) break;
      bytesRead = next.bytesRead;
    }
    await output.close();
    await input.close();
    await rename(tmp, dest);
  } catch (err) {
    await output.close().catch(() => undefined);
    await input.close().catch(() => undefined);
    await rm(tmp, { force: true });
    throw err;
  }
}

async function readExact(fh: import('node:fs/promises').FileHandle, size: number): Promise<Buffer> {
  const buf = Buffer.alloc(size);
  let got = 0;
  while (got < size) {
    const r = await fh.read(buf, got, size - got, null);
    if (r.bytesRead === 0) throw new BackupCryptoError('CORRUPT', 'The backup file is cut short.');
    got += r.bytesRead;
  }
  return buf;
}

async function openChunk(
  fh: import('node:fs/promises').FileHandle,
  key: Buffer,
  header: Buffer,
  index: number,
): Promise<{ data: Buffer; last: boolean }> {
  const raw = (await readExact(fh, 4)).readUInt32BE(0);
  const last = (raw & LAST_FLAG) !== 0;
  const len = raw & ~LAST_FLAG;
  if (len > CHUNK) throw new BackupCryptoError('CORRUPT', 'The backup file is damaged.');
  const body = await readExact(fh, len);
  const tag = await readExact(fh, TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, chunkIv(header.subarray(HEADER_LEN - PREFIX_LEN), index));
  decipher.setAAD(aad(header, last));
  decipher.setAuthTag(tag);
  try {
    return { data: Buffer.concat([decipher.update(body), decipher.final()]), last };
  } catch {
    throw new BackupCryptoError('CORRUPT', 'The backup file is damaged or has been changed.');
  }
}

/**
 * Keys already proven to open a file, by salt. scrypt is slow on purpose, so a
 * bundle restore (every part checked first, then opened) keeps one of these for
 * its single passphrase instead of deriving each key twice. Use one cache per
 * passphrase only.
 */
export type BackupKeyCache = Map<string, Buffer>;

/** Opens the header and check chunk; a wrong passphrase is refused here, before any output exists. */
async function openCheckChunk(
  input: import('node:fs/promises').FileHandle,
  passphrase: string,
  keys?: BackupKeyCache,
): Promise<{ header: Buffer; key: Buffer }> {
  const header = await readExact(input, HEADER_LEN);
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
  const cacheId = salt.toString('hex');
  const key = keys?.get(cacheId) ?? (await deriveKey(passphrase, salt));
  let check: { data: Buffer; last: boolean };
  try {
    check = await openChunk(input, key, header, 0);
  } catch (err) {
    if (err instanceof BackupCryptoError && err.code === 'CORRUPT') {
      throw new BackupCryptoError('WRONG_PASSPHRASE', 'The passphrase is wrong (or the file is damaged).');
    }
    throw err;
  }
  if (check.last) throw new BackupCryptoError('CORRUPT', 'The backup file is damaged.');
  if (!check.data.equals(CHECK_TEXT)) throw new BackupCryptoError('WRONG_PASSPHRASE', 'The passphrase is wrong.');
  // Only a key that has just opened the check chunk is kept.
  keys?.set(cacheId, key);
  return { header, key };
}

/**
 * True when `passphrase` opens this encrypted file. Reads only the header and check
 * chunk, so a bundle restore can prove every part opens before writing anything.
 */
export async function verifyBackupPassphrase(src: string, passphrase: string, keys?: BackupKeyCache): Promise<void> {
  if (!isEncryptedBackupFile(src)) {
    throw new BackupCryptoError('NOT_ENCRYPTED', 'This file is not an encrypted Mayo backup.');
  }
  if (!passphrase) throw new BackupCryptoError('EMPTY_PASSPHRASE', 'A passphrase is needed.');
  const input = await open(src, 'r');
  try {
    await openCheckChunk(input, passphrase, keys);
  } finally {
    await input.close().catch(() => undefined);
  }
}

export async function decryptBackupFile(
  src: string,
  dest: string,
  passphrase: string,
  keys?: BackupKeyCache,
): Promise<void> {
  if (!isEncryptedBackupFile(src)) {
    throw new BackupCryptoError('NOT_ENCRYPTED', 'This file is not an encrypted Mayo backup.');
  }
  if (!passphrase) throw new BackupCryptoError('EMPTY_PASSPHRASE', 'A passphrase is needed.');
  const input = await open(src, 'r');
  const tmp = `${dest}.part`;
  let output: import('node:fs/promises').FileHandle | undefined;
  try {
    const { header, key } = await openCheckChunk(input, passphrase, keys);
    output = await open(tmp, 'w', 0o600);
    let index = 1;
    for (;;) {
      const { data, last } = await openChunk(input, key, header, index++);
      if (data.length > 0) await output.write(data);
      if (last) break;
    }
    // Nothing may follow the last chunk: appended bytes mean the file was changed
    // after it was locked, even though every chunk itself still opens.
    const extra = Buffer.alloc(1);
    if ((await input.read(extra, 0, 1, null)).bytesRead > 0) {
      throw new BackupCryptoError('CORRUPT', 'The backup file is damaged or has been changed.');
    }
    await output.close();
    output = undefined;
    await rename(tmp, dest);
  } catch (err) {
    await output?.close().catch(() => undefined);
    await rm(tmp, { force: true });
    throw err;
  } finally {
    await input.close().catch(() => undefined);
  }
}
