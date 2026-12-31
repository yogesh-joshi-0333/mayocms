/**
 * @module services/system/storage-usage.ts
 * @description How much disk the site folder uses, by part (uploads, backups,
 * database, themes, plugins), for Admin → Tools and the site-health disk line.
 * The walk is bounded (a huge uploads folder must not hang the admin), links
 * are never followed, and only counts and byte totals leave this module —
 * never a file name or a path.
 */

import { lstatSync, readdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';

export interface StorageSection {
  id: 'uploads' | 'backups' | 'database' | 'themes' | 'plugins';
  label: string;
  files: number;
  bytes: number;
}

export interface StorageUsage {
  sections: StorageSection[];
  totalBytes: number;
  totalFiles: number;
  /** True when the walk hit its entry cap, so the totals are a floor, not exact. */
  truncated: boolean;
  /** Free/total bytes of the volume holding the site folder, when the OS reports it. */
  disk: { freeBytes: number; totalBytes: number } | null;
}

const DEFAULT_MAX_ENTRIES = 20_000;

export function measureStorageUsage(
  siteDir: string,
  options: { maxEntries?: number; uploadsDir?: string } = {}
): StorageUsage {
  let budget = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_ENTRIES));
  let truncated = false;

  const walk = (dir: string, section: StorageSection): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // missing or unreadable folder counts as empty
    }
    for (const name of names) {
      if (budget <= 0) {
        truncated = true;
        return;
      }
      budget -= 1;
      const path = join(dir, name);
      let stat;
      try {
        stat = lstatSync(path);
      } catch {
        continue; // vanished mid-walk
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(path, section);
      else if (stat.isFile()) {
        section.files += 1;
        section.bytes += stat.size;
      }
    }
  };

  const sections: StorageSection[] = [
    { id: 'uploads', label: 'Uploaded files', files: 0, bytes: 0 },
    { id: 'backups', label: 'Backups', files: 0, bytes: 0 },
    { id: 'database', label: 'Database', files: 0, bytes: 0 },
    { id: 'themes', label: 'Themes', files: 0, bytes: 0 },
    { id: 'plugins', label: 'Plugins', files: 0, bytes: 0 },
  ];
  const byId = Object.fromEntries(sections.map((s) => [s.id, s])) as Record<StorageSection['id'], StorageSection>;

  walk(options.uploadsDir ?? join(siteDir, 'uploads'), byId.uploads);
  walk(join(siteDir, 'data', 'backups'), byId.backups);
  // Database files only (mayo.db and its -wal/-shm companions), not all of data/.
  try {
    for (const name of readdirSync(join(siteDir, 'data'))) {
      if (!/\.db(-wal|-shm|-journal)?$/.test(name)) continue;
      if (budget <= 0) {
        truncated = true;
        break;
      }
      budget -= 1;
      try {
        const stat = lstatSync(join(siteDir, 'data', name));
        if (stat.isFile()) {
          byId.database.files += 1;
          byId.database.bytes += stat.size;
        }
      } catch {
        // vanished mid-walk
      }
    }
  } catch {
    // no data folder yet
  }
  walk(join(siteDir, 'themes'), byId.themes);
  walk(join(siteDir, 'plugins'), byId.plugins);

  let disk: StorageUsage['disk'] = null;
  try {
    const s = statfsSync(siteDir);
    disk = { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
    if (!Number.isFinite(disk.freeBytes) || !Number.isFinite(disk.totalBytes) || disk.totalBytes <= 0) disk = null;
  } catch {
    disk = null; // statfs missing on this platform: skip, like the updater does
  }

  return {
    sections,
    totalBytes: sections.reduce((sum, s) => sum + s.bytes, 0),
    totalFiles: sections.reduce((sum, s) => sum + s.files, 0),
    truncated,
    disk,
  };
}
