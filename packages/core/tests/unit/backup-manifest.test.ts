import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildBundleManifest, verifyBundleManifest } from '../../src/server/services/db/backup-manifest.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mayo-manifest-'));
  mkdirSync(join(dir, 'media'));
  writeFileSync(join(dir, 'db.sql'), 'select 1;');
  writeFileSync(join(dir, 'media', 'a.webp'), Buffer.alloc(3000, 7));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const parts = () => [
  { name: 'database', file: 'db.sql' },
  { name: 'media/a.webp', file: 'media/a.webp' },
];

describe('backup bundle manifest (#102)', () => {
  it('lists every part with size and sha256', async () => {
    const m = await buildBundleManifest(dir, parts(), new Date('2026-12-27T00:00:00Z'));
    expect(m.version).toBe(1);
    expect(m.createdAt).toBe('2026-12-27T00:00:00.000Z');
    expect(m.parts).toHaveLength(2);
    expect(m.parts[0]).toEqual({ name: 'database', file: 'db.sql', size: 9, sha256: createHash('sha256').update('select 1;').digest('hex') });
    expect(m.parts[1].size).toBe(3000);
  });

  it('verifies a bundle that is untouched', async () => {
    const m = await buildBundleManifest(dir, parts());
    expect(await verifyBundleManifest(dir, m)).toEqual([]);
  });

  it('finds a changed, a missing and a cut part', async () => {
    const m = await buildBundleManifest(dir, parts());
    writeFileSync(join(dir, 'db.sql'), 'select 2;');
    expect(await verifyBundleManifest(dir, m)).toEqual([{ name: 'database', problem: 'CHANGED' }]);
    rmSync(join(dir, 'media', 'a.webp'));
    expect(await verifyBundleManifest(dir, m)).toEqual([
      { name: 'database', problem: 'CHANGED' },
      { name: 'media/a.webp', problem: 'MISSING' },
    ]);
    writeFileSync(join(dir, 'media', 'a.webp'), Buffer.alloc(10, 7));
    expect((await verifyBundleManifest(dir, m))[1]).toEqual({ name: 'media/a.webp', problem: 'SIZE' });
  });

  it('refuses part files that leave the bundle folder', async () => {
    await expect(buildBundleManifest(dir, [{ name: 'x', file: '../etc/passwd' }])).rejects.toThrow(/outside/);
    const m = await buildBundleManifest(dir, parts());
    m.parts[0].file = '../../etc/passwd';
    expect(await verifyBundleManifest(dir, m)).toEqual([{ name: 'database', problem: 'UNSAFE_PATH' }]);
  });

  it('refuses two parts with one name', async () => {
    await expect(buildBundleManifest(dir, [parts()[0], parts()[0]])).rejects.toThrow(/twice/);
  });
});

describe('backup bundle file list (#102)', () => {
  it('lists files of media, themes, plugins and config, sorted, without symlinks and node_modules', async () => {
    const { listBundleFiles } = await import('../../src/server/services/db/backup-manifest.js');
    const { symlinkSync } = await import('node:fs');
    mkdirSync(join(dir, 'themes', 'a', 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(dir, 'plugins'));
    writeFileSync(join(dir, 'themes', 'a', 'theme.json'), '{}');
    writeFileSync(join(dir, 'themes', 'a', 'node_modules', 'x', 'i.js'), '1');
    writeFileSync(join(dir, 'plugins', 'p.json'), '{}');
    writeFileSync(join(dir, 'mayo.config.json'), '{}');
    // Windows lets everyone make a junction, but a file link only with extra rights.
    if (process.platform === 'win32') symlinkSync(join(dir, 'plugins'), join(dir, 'media', 'link.txt'), 'junction');
    else symlinkSync('/etc/hostname', join(dir, 'media', 'link.txt'));
    const files = await listBundleFiles(dir, ['media', 'themes', 'plugins', 'missing'], ['mayo.config.json']);
    expect(files.map((f) => f.file)).toEqual([
      'media/a.webp',
      'mayo.config.json',
      'plugins/p.json',
      'themes/a/theme.json',
    ].sort());
    expect(files[0].name).toBe(files[0].file);
  });
});
