// Makes the setup code during the Vercel build (vercel.json), so nobody has to invent and paste a secret.
// The code is printed once in the build log (only the project owner sees it); the deployment keeps only its hash in
// packages/core/dist/setup-code.sha256, which api/_boot.mjs hands to Mayo. Does nothing when MAYO_SETUP_TOKEN is already set.
//   node scripts/vercel-setup-code.mjs
import { createHash, randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // same as services/installer/setup-token.ts
export const makeCode = () =>
  Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)])
    .join('')
    .match(/.{4}/g)
    .join('-');
export const hashCode = (code) => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

export function writeSetupCode(env = process.env, dir = resolve(import.meta.dirname, '..', 'packages', 'core', 'dist')) {
  if (env.MAYO_SETUP_TOKEN?.trim()) return null;
  const code = makeCode();
  writeFileSync(join(dir, 'setup-code.sha256'), `${hashCode(code)}\n`);
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const code = writeSetupCode();
  if (code) console.log(`\n==============================\n  YOUR SETUP CODE: ${code}\n  Open /setup on your site and type it. It is shown only here.\n==============================\n`);
  else console.log('Setup code: using MAYO_SETUP_TOKEN.');
}
