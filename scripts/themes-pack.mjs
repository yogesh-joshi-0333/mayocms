#!/usr/bin/env node
// Builds the paid themes into marketplace ZIPs. Their source is in the private mayo-premium repository:
// set MAYO_PREMIUM_DIR to its themes/ folder.
//   npm run themes:pack                         all themes
//   npm run themes:pack -- studio journal       some themes
//   npm run themes:pack -- --key publisher.pem  also sign each ZIP (marketplace:sign)
// Each theme is staged with <themes>/_shared (components -> components/shared,
// public -> public/<slug>, pages -> pages), then built with `mayo theme:build` into an astro-ssr ZIP in
// <themes>/dist/<slug>-<version>.zip. Run `npm run build` first.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const themesDir = process.env.MAYO_PREMIUM_DIR ? resolve(process.env.MAYO_PREMIUM_DIR) : '';
const sharedDir = join(themesDir, '_shared');
const outDir = join(themesDir, 'dist');
const cli = join(root, 'packages', 'core', 'dist', 'server', 'cli.js');

const args = process.argv.slice(2);
const keyIdx = args.indexOf('--key');
const keyFile = keyIdx >= 0 ? args[keyIdx + 1] : undefined;
if (keyIdx >= 0 && !keyFile) fail('--key needs a private key file');
const wanted = args.filter((a, i) => !a.startsWith('--') && (keyIdx < 0 || i !== keyIdx + 1));

function fail(message) {
  console.error(`themes:pack: ${message}`);
  process.exit(1);
}

if (!themesDir || !existsSync(themesDir)) fail('set MAYO_PREMIUM_DIR to the themes folder of the mayo-premium repository.');
if (!existsSync(cli)) fail('packages/core/dist is missing: run `npm run build` first.');
// An old dist packs old code. Stop when any source file is newer than the built CLI.
{
  const builtAt = statSync(cli).mtimeMs;
  const newest = (dir) => {
    let m = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      m = Math.max(m, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
    }
    return m;
  };
  const srcDir = join(root, 'packages', 'core', 'src');
  if (!process.env.MAYO_PACK_SKIP_DIST_CHECK && existsSync(srcDir) && newest(srcDir) > builtAt + 1000) {
    fail('packages/core/dist is older than packages/core/src: run `npm install` and `npm run build` first (or set MAYO_PACK_SKIP_DIST_CHECK=1).');
  }
}
if (keyFile && !existsSync(resolve(keyFile))) fail(`key file not found: ${keyFile}`);

const slugs = readdirSync(themesDir, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('_') && e.name !== 'dist' && existsSync(join(themesDir, e.name, 'theme.json')))
  .map((e) => e.name)
  .filter((s) => wanted.length === 0 || wanted.includes(s));
for (const w of wanted) if (!slugs.includes(w)) fail(`unknown theme "${w}"`);

function run(cmdArgs) {
  const res = spawnSync(process.execPath, [cli, ...cmdArgs], { cwd: root, encoding: 'utf8', env: { ...process.env, LOG_LEVEL: 'silent' } });
  if (res.status !== 0) fail(`${cmdArgs[0]} failed:\n${res.stdout}\n${res.stderr}`);
  return res.stdout.trim();
}

/** Copies a theme plus the shared kit into a temporary folder; returns the staged theme folder. */
function stageTheme(slug, into) {
  const stage = join(into, slug);
  // Screenshots and README are listing material, not part of the installable theme.
  cpSync(join(themesDir, slug), stage, {
    recursive: true,
    filter: (src) => !['node_modules', 'screenshots', 'README.md'].includes(basename(src)),
  });
  cpSync(join(sharedDir, 'components'), join(stage, 'components', 'shared'), { recursive: true });
  cpSync(join(sharedDir, 'public'), join(stage, 'public', slug), { recursive: true });
  cpSync(join(sharedDir, 'pages'), join(stage, 'pages'), { recursive: true });
  return stage;
}

mkdirSync(outDir, { recursive: true });
const results = [];
for (const slug of slugs) {
  const manifest = JSON.parse(readFileSync(join(themesDir, slug, 'theme.json'), 'utf8'));
  if (manifest.slug !== slug) fail(`${slug}/theme.json has slug "${manifest.slug}"`);
  const tmp = mkdtempSync(join(tmpdir(), 'mayo-theme-pack-'));
  try {
    const zip = join(outDir, `${slug}-${manifest.version}.zip`);
    run(['theme:build', stageTheme(slug, tmp), '--out', zip]);
    const sha256 = createHash('sha256').update(readFileSync(zip)).digest('hex');
    const lines = [`${slug} ${manifest.version}`, `  zip:    ${zip}`, `  sha256: ${sha256}`];
    if (keyFile) {
      const signed = run(['marketplace:sign', zip, '--key', resolve(keyFile)]);
      const signature = /signature:\s*(\S+)/.exec(signed)?.[1];
      if (!signature) fail(`marketplace:sign printed no signature for ${slug}`);
      lines.push(`  signature: ${signature}`);
    }
    const signaturePart = lines.find((l) => l.includes('signature:'))?.split(/signature:\s*/)[1];
    lines.push(`  catalogue "compiled": { "downloadUrl": "<where you put the ZIP>", "sha256": "${sha256}"${signaturePart ? `, "signature": "${signaturePart}"` : ''} }`);
    console.log(lines.join('\n'));
    results.push({ slug, version: manifest.version, zip, sha256 });
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
console.log(`\nPacked ${results.length} theme(s) into ${outDir}`);
