// Compiles the free themes into Mayo's own themes folder, as part of the Vercel build (vercel.json). A Vercel Function
// can neither build a theme nor keep an uploaded one, so there the themes have to be part of the deployment.
//   node scripts/vercel-themes.mjs [slug ...]      after `npm run build`
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const core = join(root, 'packages', 'core');
const AdmZip = createRequire(join(core, 'package.json'))('adm-zip');
const run = promisify(execFile);

const all = readdirSync(join(root, 'free-themes')).filter((s) => existsSync(join(root, 'free-themes', s, 'theme.json')));
const queue = process.argv.slice(2).length ? process.argv.slice(2) : all;
const temp = mkdtempSync(join(tmpdir(), 'mayo-themes-'));

async function worker() {
  for (let slug; (slug = queue.shift()); ) {
    const zip = join(temp, `${slug}.zip`);
    await run(process.execPath, [join(core, 'dist', 'server', 'cli.js'), 'theme:build', join(root, 'free-themes', slug), '--out', zip]);
    rmSync(join(core, 'themes', slug), { recursive: true, force: true });
    new AdmZip(zip).extractAllTo(join(core, 'themes'), true);
    console.log(`theme ${slug} ready`);
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(3, availableParallelism()) }, worker));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
