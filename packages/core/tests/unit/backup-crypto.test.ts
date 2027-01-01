import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  BackupCryptoError,
  decryptBackupFile,
  encryptBackupFile,
  isEncryptedBackupFile,
} from '../../src/server/services/db/backup-crypto.js';

// #102: backup files can be locked with a passphrase (AES-256-GCM, chunked, so memory stays small).
describe('backup encryption (#102)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mayo-backup-crypto-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const plain = (name: string, data: Buffer) => {
    const p = join(dir, name);
    writeFileSync(p, data);
    return p;
  };

  it('round-trips a file bigger than one chunk', async () => {
    const data = randomBytes(2_500_000);
    const src = plain('a.bin', data);
    await encryptBackupFile(src, join(dir, 'a.enc'), 'correct horse battery');
    expect(isEncryptedBackupFile(join(dir, 'a.enc'))).toBe(true);
    expect(isEncryptedBackupFile(src)).toBe(false);
    expect(readFileSync(join(dir, 'a.enc')).includes(data.subarray(0, 64))).toBe(false);
    await decryptBackupFile(join(dir, 'a.enc'), join(dir, 'a.out'), 'correct horse battery');
    expect(readFileSync(join(dir, 'a.out')).equals(data)).toBe(true);
  });

  it('round-trips an empty file', async () => {
    const src = plain('e.bin', Buffer.alloc(0));
    await encryptBackupFile(src, join(dir, 'e.enc'), 'pass-phrase-1');
    await decryptBackupFile(join(dir, 'e.enc'), join(dir, 'e.out'), 'pass-phrase-1');
    expect(statSync(join(dir, 'e.out')).size).toBe(0);
  });

  it('a wrong passphrase fails at once and writes nothing', async () => {
    const src = plain('w.bin', randomBytes(5000));
    await encryptBackupFile(src, join(dir, 'w.enc'), 'right-pass');
    const err = await decryptBackupFile(join(dir, 'w.enc'), join(dir, 'w.out'), 'wrong-pass').catch((e) => e);
    expect(err).toBeInstanceOf(BackupCryptoError);
    expect((err as BackupCryptoError).code).toBe('WRONG_PASSPHRASE');
    expect(() => statSync(join(dir, 'w.out'))).toThrow();
  });

  it('a changed byte or a cut file is refused and leaves no output', async () => {
    const src = plain('t.bin', randomBytes(1_200_000));
    await encryptBackupFile(src, join(dir, 't.enc'), 'pass-phrase-2');
    const enc = readFileSync(join(dir, 't.enc'));

    const flipped = Buffer.from(enc);
    flipped[flipped.length - 100] ^= 0xff;
    writeFileSync(join(dir, 'f.enc'), flipped);
    await expect(decryptBackupFile(join(dir, 'f.enc'), join(dir, 'f.out'), 'pass-phrase-2')).rejects.toBeInstanceOf(BackupCryptoError);
    expect(() => statSync(join(dir, 'f.out'))).toThrow();

    writeFileSync(join(dir, 'c.enc'), enc.subarray(0, enc.length - 2_000));
    await expect(decryptBackupFile(join(dir, 'c.enc'), join(dir, 'c.out'), 'pass-phrase-2')).rejects.toBeInstanceOf(BackupCryptoError);
    expect(() => statSync(join(dir, 'c.out'))).toThrow();
  });

  it('refuses bytes appended after the last chunk and leaves no output', async () => {
    const src = plain('x.bin', Buffer.from('hello backup'));
    await encryptBackupFile(src, join(dir, 'x.enc'), 'pass-phrase-3');
    const enc = readFileSync(join(dir, 'x.enc'));
    writeFileSync(join(dir, 'x2.enc'), Buffer.concat([enc, Buffer.from('trailing')]));
    await expect(decryptBackupFile(join(dir, 'x2.enc'), join(dir, 'x.out'), 'pass-phrase-3')).rejects.toMatchObject({ code: 'CORRUPT' });
    expect(() => statSync(join(dir, 'x.out'))).toThrow();
  });

  it('refuses an empty passphrase and a file that is not encrypted', async () => {
    const src = plain('n.bin', Buffer.from('hello'));
    await expect(encryptBackupFile(src, join(dir, 'n.enc'), '')).rejects.toBeInstanceOf(BackupCryptoError);
    await expect(decryptBackupFile(src, join(dir, 'n.out'), 'x-pass-phrase')).rejects.toMatchObject({ code: 'NOT_ENCRYPTED' });
  });
});
