/**
 * @module services/auth/password.ts
 * @description Argon2id password hashing and verification utilities.
 *
 * Related: TASK-201, Rule 4 (Security by Design)
 */

import argon2 from 'argon2';

// Precomputed dummy hash for timing-attack mitigation when user is not found
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function hashPassword(plainPassword: string): Promise<string> {
  return argon2.hash(plainPassword, {
    type: argon2.argon2id,
    memoryCost: 65536, // 64 MiB
    timeCost: 3,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, plainPassword: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plainPassword);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(plainPassword: string): Promise<void> {
  try {
    await argon2.verify(DUMMY_ARGON2_HASH, plainPassword);
  } catch {
    // Expected to fail; consumes comparable CPU/memory time
  }
}
