// Backup/restore RTO smoke test (task 166): bundle a throwaway site, delete
// it, restore the bundle into a fresh folder, and compare every file by
// SHA-256. Prints one JSON evidence line (times, file count, bytes) so a
// freeze/release run can paste it into its evidence bundle.
//
// This proves the bundle round-trip and measures how long the restore step
// takes on this machine. It does NOT prove a real site's database restore,
// another operating system, or PostgreSQL/MySQL: run those separately and
// say so in the evidence.
//
// Usage (after `npm run build`):  node scripts/backup-rto-smoke.mjs [--keep]
// Exit codes: 0 restored identical, 1 mismatch/error, 2 not built yet.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const bundleModule = join(repo, 'packages', 'core', 'dist', 'server', 'services', 'db', 'backup-bundle.js');
if (!existsSync(bundleModule)) {
  console.error('Not built yet: run `npm run build` first, then re-run this script.');
  process.exit(2);
}
const { createBackupBundle, checkBackupBundle, restoreBackupBundle } = await import(bundleModule);

const keep = process.argv.includes('--keep');
const root = mkdtempSync(join(tmpdir(), 'mayo-rto-smoke-'));
const site = join(root, 'site');
const restored = join(root, 'restored-site');
const bundle = join(root, 'bundle');

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
function treeHashes(dir) {
  const out = new Map();
  for (const entry of readdirSync(dir, { recursive: true })) {
    const file = join(dir, entry);
    if (statSync(file).isFile()) out.set(relative(dir, file).split(sep).join('/'), sha256(file));
  }
  return out;
}

try {
  // A small but non-trivial site: media in nested folders, a theme, a plugin,
  // config, and a stand-in database backup file.
  mkdirSync(join(site, 'uploads', '2026', '12'), { recursive: true });
  mkdirSync(join(site, 'themes', 'smoke'), { recursive: true });
  mkdirSync(join(site, 'plugins', 'smoke'), { recursive: true });
  mkdirSync(join(site, 'config'), { recursive: true });
  writeFileSync(join(site, 'uploads', '2026', '12', 'photo.webp'), randomBytes(256 * 1024));
  writeFileSync(join(site, 'uploads', 'logo.webp'), randomBytes(32 * 1024));
  writeFileSync(join(site, 'themes', 'smoke', 'theme.json'), '{"id":"smoke"}\n');
  writeFileSync(join(site, 'plugins', 'smoke', 'plugin.json'), '{"id":"smoke"}\n');
  writeFileSync(join(site, 'config', 'site.json'), '{"title":"RTO smoke"}\n');
  const databaseBackup = join(root, 'database.bak');
  writeFileSync(databaseBackup, randomBytes(128 * 1024));

  const before = treeHashes(site);
  const bytes = [...before.keys()].reduce((sum, name) => sum + statSync(join(site, name)).size, 0);

  const bundleStart = Date.now();
  const made = await createBackupBundle({ siteDir: site, outDir: bundle, databaseBackup });
  const bundleMs = Date.now() - bundleStart;
  const checked = await checkBackupBundle(bundle);

  // The disaster: the site folder is gone. Only the bundle survives.
  rmSync(site, { recursive: true, force: true });

  const restoreStart = Date.now();
  const restoredDb = join(root, 'restored-database.bak');
  const result = await restoreBackupBundle({ bundleDir: bundle, siteDir: restored, databaseDest: restoredDb });
  const rtoMs = Date.now() - restoreStart;

  const after = treeHashes(restored);
  const mismatches = [...before.entries()].filter(([name, hash]) => after.get(name) !== hash).map(([name]) => name);
  const extra = [...after.keys()].filter((name) => !before.has(name));
  const databaseOk = sha256(restoredDb) === sha256(databaseBackup);
  const ok = mismatches.length === 0 && extra.length === 0 && databaseOk && result.files === made.files;

  console.log(
    JSON.stringify({
      smoke: 'backup-bundle-rto',
      ok,
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`,
      files: before.size,
      bytes,
      bundleParts: checked.parts.length,
      bundleMs,
      rtoMs,
      databaseOk,
      mismatches,
      extra,
      note: 'Bundle round-trip on this machine only; real database restore and other OS/engines are separate evidence.',
    })
  );
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  console.error(`backup RTO smoke failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  if (keep) console.error(`Kept smoke folder: ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
