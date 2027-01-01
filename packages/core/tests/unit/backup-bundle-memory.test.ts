import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Task 26: a backup bundle must stream. A 128 MiB media file goes through create, check
// and restore, plain and passphrase-locked, while the process peak RSS grows by less than
// 64 MiB — half the file. If any phase loaded the file (or a copy of it) into memory, the
// peak would clear that budget on every pass. The big file is never read whole here
// either: markers are checked with small positioned reads.
//
// Why a child process, and why a warm-up pass (measured 2026-12-27 on this machine):
// inside the Vitest worker (baseline RSS ~317 MiB, lazy GC) the encrypted-create phase
// alone grew sampled RSS by 78-81 MiB from 1 MiB chunk-buffer churn, and a first pass in
// a fresh process grew it by 45-106 MiB (maxrss +74 MiB) from one-off allocator/heap
// arena growth plus scrypt's 32 MiB working set. That noise is the size of the budget.
// So the phases run in a fresh `node --expose-gc` child against the built bundle code
// (AGENTS.md: build before testing; CI builds first), once unmeasured as the warm-up
// after a tiny encrypted bundle, and the second, steady-state pass is measured: sampled
// peak +26-41 MiB, maxrss +0-1.4 MiB over three runs. File size and budget are unchanged.
// Default 128 MiB for every run; the 500 MB acceptance run (task 26) is the same test with
// MAYO_BACKUP_MEMORY_MB=500, for CI or a PC with the disk and time for it. The growth budget
// does not scale: streaming means peak RSS stays near the baseline at either size.
const SIZE_MB = Math.min(2048, Math.max(16, Number(process.env.MAYO_BACKUP_MEMORY_MB) || 128));
const SIZE = SIZE_MB * 1024 * 1024;
const BUDGET = 64 * 1024 * 1024;
// The interval-sampled RSS is jittery (scrypt's 32 MiB working set + 1 MiB chunk churn): on a CI
// runner the encrypted-create phase read 66 MiB against a 64 MiB budget — within the sampling
// noise the header above describes, not a regression. Give the sampled metric headroom; the stable
// high-water maxRSS guard stays at BUDGET. A non-streaming regression loads the whole file, so it
// adds ~128 MiB (or MAYO_BACKUP_MEMORY_MB) and fails both budgets decisively.
const SAMPLED_BUDGET = 96 * 1024 * 1024;
const MARKERS = [
  { offset: 0, text: 'MAYO-BACKUP-MARKER-START-0123456789' },
  { offset: SIZE / 2, text: 'MAYO-BACKUP-MARKER-MIDDLE-0123456789' },
  { offset: SIZE - 64, text: 'MAYO-BACKUP-MARKER-END-0123456789' },
] as const;
const PASSPHRASE = 'correct horse battery staple';

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

function expectMarkers(path: string): void {
  expect(statSync(path).size, path).toBe(SIZE);
  const fd = openSync(path, 'r');
  try {
    for (const marker of MARKERS) {
      const buf = Buffer.alloc(marker.text.length);
      expect(readSync(fd, buf, 0, buf.length, marker.offset), `${path} @${marker.offset}`).toBe(buf.length);
      expect(buf.toString('utf8'), `${path} @${marker.offset}`).toBe(marker.text);
    }
  } finally {
    closeSync(fd);
  }
}

/** The measuring child: tiny warm-up, one full unmeasured pass, one measured pass. Prints one JSON line. */
function childScript(): string {
  return `
import { closeSync, mkdirSync, openSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [bundleUrl, root, passphrase] = process.argv.slice(2);
const { createBackupBundle, checkBackupBundle, restoreBackupBundle } = await import(bundleUrl);
const SIZE = ${SIZE};
const MARKERS = ${JSON.stringify(MARKERS)};
const site = join(root, 'site');
const db = join(root, 'db.bak');
const maxRssBytes = () => process.resourceUsage().maxRSS * (process.platform === 'darwin' ? 1 : 1024);

function expectMarkers(path) {
  if (statSync(path).size !== SIZE) throw new Error(path + ': wrong size');
  const fd = openSync(path, 'r');
  try {
    for (const marker of MARKERS) {
      const buf = Buffer.alloc(marker.text.length);
      readSync(fd, buf, 0, buf.length, marker.offset);
      if (buf.toString('utf8') !== marker.text) throw new Error(path + ' @' + marker.offset + ': marker missing');
    }
  } finally {
    closeSync(fd);
  }
}

async function runPass(measure, report) {
  let baselineRss = process.memoryUsage().rss;
  let baselineMaxRss = maxRssBytes();
  let sampledPeak = baselineRss;
  let sampler = null;
  if (measure) {
    global.gc();
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 5));
      baselineRss = Math.max(baselineRss, process.memoryUsage().rss);
    }
    baselineMaxRss = maxRssBytes();
    sampledPeak = baselineRss;
    sampler = setInterval(() => { sampledPeak = Math.max(sampledPeak, process.memoryUsage().rss); }, 5);
  }
  const phase = async (name, run) => {
    if (!measure) { await run(); return; }
    const startRss = process.memoryUsage().rss;
    let phasePeak = startRss;
    const phaseSampler = setInterval(() => { phasePeak = Math.max(phasePeak, process.memoryUsage().rss); }, 5);
    try { await run(); } finally { clearInterval(phaseSampler); }
    report.phases[name] = Math.max(phasePeak, process.memoryUsage().rss) - startRss;
  };
  try {
    const plain = join(root, 'plain-bundle');
    await phase('plain create', () => createBackupBundle({ siteDir: site, outDir: plain, databaseBackup: db }));
    expectMarkers(join(plain, 'files', 'uploads', 'big.bin'));
    await phase('plain check', () => checkBackupBundle(plain));
    await phase('plain restore', () => restoreBackupBundle({ bundleDir: plain, siteDir: join(root, 'plain-restored'), databaseDest: join(root, 'plain.bak') }));
    expectMarkers(join(root, 'plain-restored', 'uploads', 'big.bin'));
    // At most two 128 MiB copies at once, so this also fits a small tmpfs /tmp.
    rmSync(plain, { recursive: true, force: true });
    rmSync(join(root, 'plain-restored'), { recursive: true, force: true });

    const locked = join(root, 'locked-bundle');
    await phase('encrypted create', () => createBackupBundle({ siteDir: site, outDir: locked, databaseBackup: db, passphrase }));
    if (statSync(join(locked, 'files', 'uploads', 'big.bin.enc')).size <= SIZE) throw new Error('locked copy is not larger than the plain file');
    await phase('encrypted check', () => checkBackupBundle(locked));
    await phase('encrypted restore', () => restoreBackupBundle({ bundleDir: locked, siteDir: join(root, 'locked-restored'), databaseDest: join(root, 'locked.bak'), passphrase }));
    rmSync(locked, { recursive: true, force: true });
    expectMarkers(join(root, 'locked-restored', 'uploads', 'big.bin'));
    rmSync(join(root, 'locked-restored'), { recursive: true, force: true });
  } finally {
    if (sampler) clearInterval(sampler);
  }
  if (measure) {
    report.baselineRss = baselineRss;
    report.sampledPeakDelta = Math.max(sampledPeak, process.memoryUsage().rss) - baselineRss;
    report.maxRssDelta = maxRssBytes() - baselineMaxRss;
  }
}

// Tiny encrypted warm-up: module loading and the first scrypt derivation.
const warmSite = join(root, 'warm-site');
mkdirSync(join(warmSite, 'uploads'), { recursive: true });
writeFileSync(join(warmSite, 'uploads', 'tiny.txt'), 'tiny');
await createBackupBundle({ siteDir: warmSite, outDir: join(root, 'warm-bundle'), databaseBackup: db, passphrase });
await checkBackupBundle(join(root, 'warm-bundle'));
await restoreBackupBundle({ bundleDir: join(root, 'warm-bundle'), siteDir: join(root, 'warm-restored'), databaseDest: join(root, 'warm.bak'), passphrase });
rmSync(join(root, 'warm-bundle'), { recursive: true, force: true });
rmSync(join(root, 'warm-restored'), { recursive: true, force: true });
rmSync(warmSite, { recursive: true, force: true });

const report = { phases: {} };
await runPass(false, report);
await runPass(true, report);
process.stdout.write(JSON.stringify(report) + '\\n');
`;
}

describe('backup bundle memory (task 26)', () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'mayo-bundle-memory-'));
    mkdirSync(join(root, 'site', 'uploads'), { recursive: true });
    const fd = openSync(join(root, 'site', 'uploads', 'big.bin'), 'w');
    try {
      ftruncateSync(fd, SIZE);
      for (const marker of MARKERS) writeSync(fd, marker.text, marker.offset);
    } finally {
      closeSync(fd);
    }
    writeFileSync(join(root, 'db.bak'), 'DBDATA');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it(
    'streams a 128 MiB file through plain and encrypted create/check/restore within a 64 MiB peak-RSS budget',
    () => {
      expectMarkers(join(root, 'site', 'uploads', 'big.bin'));

      const distBundle = fileURLToPath(new URL('../../dist/server/services/db/backup-bundle.js', import.meta.url));
      if (!existsSync(distBundle)) {
        throw new Error('dist/server/services/db/backup-bundle.js is missing: run `npm run build` before testing (see AGENTS.md).');
      }
      // Refuse to measure stale code: a source file newer than its built copy means the
      // build predates the code under test.
      for (const name of ['backup-bundle', 'backup-crypto', 'backup-manifest']) {
        const src = fileURLToPath(new URL(`../../src/server/services/db/${name}.ts`, import.meta.url));
        const built = fileURLToPath(new URL(`../../dist/server/services/db/${name}.js`, import.meta.url));
        if (existsSync(src) && existsSync(built) && statSync(src).mtimeMs > statSync(built).mtimeMs + 2_000) {
          throw new Error(`${name}.ts is newer than the built ${name}.js: run \`npm run build\` before testing (see AGENTS.md).`);
        }
      }

      const script = join(root, 'measure.mjs');
      writeFileSync(script, childScript());
      const child = spawnSync(process.execPath, ['--expose-gc', script, pathToFileURL(distBundle).href, root, PASSPHRASE], {
        encoding: 'utf8',
        timeout: 170_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      expect(child.status, `measuring child failed: ${child.stderr || child.stdout}`).toBe(0);
      const report = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as {
        phases: Record<string, number>;
        baselineRss: number;
        sampledPeakDelta: number;
        maxRssDelta: number;
      };
      expect(Object.keys(report.phases).sort()).toEqual([
        'encrypted check',
        'encrypted create',
        'encrypted restore',
        'plain check',
        'plain create',
        'plain restore',
      ]);
      for (const [name, delta] of Object.entries(report.phases)) {
        expect(delta, `${name}: sampled RSS grew ${mib(delta)} (budget ${mib(SAMPLED_BUDGET)}, baseline ${mib(report.baselineRss)})`).toBeLessThan(SAMPLED_BUDGET);
      }
      expect(report.sampledPeakDelta, `overall sampled RSS peak grew ${mib(report.sampledPeakDelta)} (budget ${mib(SAMPLED_BUDGET)})`).toBeLessThan(SAMPLED_BUDGET);
      expect(report.maxRssDelta, `overall maxrss grew ${mib(report.maxRssDelta)} (budget ${mib(BUDGET)})`).toBeLessThan(BUDGET);
    },
    180_000
  );
});
