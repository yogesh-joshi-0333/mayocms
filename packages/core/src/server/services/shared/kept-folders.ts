/**
 * @module services/shared/kept-folders.ts
 * @description Themes and plugins on a host that keeps no files (MAYO_PACKAGES_STORE=db): every added folder is also
 * kept in the database as a ZIP, and each copy of Mayo puts back what its own disk lacks. The folders hold code, so
 * each one is signed with MAYO_SECRET_KEY, which is not in the database: a row written by anyone else is not unpacked.
 */

import { timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import AdmZip from 'adm-zip';
import { eq, inArray } from 'drizzle-orm';
import { execAll, execGet, execRun } from '../../db/async-adapter.js';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { getSiteDir, PACKAGE_DIR } from '../../config/paths.js';
import { createLogger } from '../../logger.js';
import { signWithSecret } from '../ai/secret-box.js';
import { getDbSharedState } from './shared-state.js';

/** Bumped whenever a theme or plugin is added, changed, removed, switched on or off. */
export const PACKAGES_VERSION = 'packages';

/** The only folders that may be kept, relative to the site folder. */
const KEPT_PATH = /^(?:themes\/(?:\.previous\/)?[a-z0-9-]+|plugins\/(?:\.previous\/)?[a-z0-9-]+|\.mayo\/theme-builds\/[a-z0-9-]+\/[a-z0-9-]+)$/;

export const packagesInDatabase = (): boolean => process.env.MAYO_PACKAGES_STORE === 'db';

const sign = (path: string, zip: Buffer) => signWithSecret('kept-folder', path, zip);

/** Tells the other copies of Mayo (MAYO_SHARED_STATE=db) to look at the themes and plugins again. */
export async function announcePackageChange(): Promise<void> {
  await getDbSharedState()?.bumpVersion(PACKAGES_VERSION);
}

/** What this disk holds: folder -> signature of the kept version it came from. */
const stateFile = (baseDir: string) => join(baseDir, 'data', 'kept-folders.json');

function readState(baseDir: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(stateFile(baseDir), 'utf8')) as Record<string, string>;
  } catch {
    return {}; // nothing restored yet, or damaged: everything is unpacked again
  }
}

function writeState(baseDir: string, state: Record<string, string>): void {
  mkdirSync(join(baseDir, 'data'), { recursive: true });
  writeFileSync(stateFile(baseDir), JSON.stringify(state));
}

let queue: Promise<unknown> = Promise.resolve();
/** One at a time: a restore must not see an install half recorded. */
function exclusive<T>(run: () => Promise<T>): Promise<T> {
  const result = queue.then(run);
  queue = result.catch(() => undefined);
  return result;
}

function assertKeptPath(path: string): void {
  if (!KEPT_PATH.test(path)) throw new Error(`"${path}" is not a theme or plugin folder.`);
}

/** Keeps the current content of these folders. When that fails, the version kept before returns. */
export async function keepFolders(db: MayoDB, paths: string[], baseDir: string = getSiteDir()): Promise<void> {
  if (packagesInDatabase()) await exclusive(() => keep(db, paths, baseDir));
  await announcePackageChange();
}

async function keep(db: MayoDB, paths: string[], baseDir: string): Promise<void> {
  const { keptFolders } = schemaFor(db);
  try {
    for (const path of paths) {
      assertKeptPath(path);
      const zip = new AdmZip();
      zip.addLocalFolder(join(baseDir, path));
      const buffer = zip.toBuffer();
      const values = { mac: sign(path, buffer), data: buffer.toString('base64'), updatedAt: new Date().toISOString() };
      await execRun(db.insert(keptFolders).values({ path, ...values }).onConflictDoUpdate({ target: keptFolders.path, set: values }));
      writeState(baseDir, { ...readState(baseDir), [path]: values.mac });
    }
    linkMayo(baseDir);
  } catch (err) {
    const state = readState(baseDir);
    for (const path of paths) if (path in state) state[path] = ''; // not what is kept any more: replace it
    writeState(baseDir, state);
    await restore(db, baseDir).catch(() => undefined);
    throw err;
  }
}

/** Forgets folders that were removed from this disk; the other copies then remove theirs. */
export async function forgetFolders(db: MayoDB, paths: string[], baseDir: string = getSiteDir()): Promise<void> {
  if (packagesInDatabase() && paths.length > 0) await exclusive(async () => {
    const { keptFolders } = schemaFor(db);
    await execRun(db.delete(keptFolders).where(inArray(keptFolders.path, paths)));
    const state = readState(baseDir);
    for (const path of paths) delete state[path];
    writeState(baseDir, state);
  });
  await announcePackageChange();
}

/** Keeps the build that goes live and forgets the theme's older ones. */
export async function keepThemeBuild(db: MayoDB, slug: string, buildId: string, baseDir: string = getSiteDir()): Promise<void> {
  if (!packagesInDatabase()) return;
  const path = `.mayo/theme-builds/${slug}/${buildId}`;
  await keepFolders(db, [path], baseDir);
  await forgetThemeBuilds(db, slug, baseDir, path);
}

export async function forgetThemeBuilds(db: MayoDB, slug: string, baseDir: string = getSiteDir(), except?: string): Promise<void> {
  if (!packagesInDatabase()) return;
  const { keptFolders } = schemaFor(db);
  const rows = await execAll(db.select({ path: keptFolders.path }).from(keptFolders));
  await forgetFolders(db, rows.map((r) => r.path).filter((p) => p.startsWith(`.mayo/theme-builds/${slug}/`) && p !== except), baseDir);
}

/** Compiled themes import "mayocms/theme"; a site folder outside any install (such as /tmp) cannot find it. */
export function linkMayo(baseDir: string = getSiteDir()): void {
  try {
    createRequire(join(baseDir, 'themes', 'x.js')).resolve('mayocms/theme');
  } catch {
    const link = join(baseDir, 'node_modules', 'mayocms');
    if (existsSync(link)) return;
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(PACKAGE_DIR, link, 'junction');
  }
}

/** Brings this disk in line with the database. Returns the folders that were replaced or removed. */
export async function syncKeptFolders(db: MayoDB, baseDir: string = getSiteDir()): Promise<string[]> {
  return packagesInDatabase() ? exclusive(() => restore(db, baseDir)) : [];
}

async function restore(db: MayoDB, baseDir: string): Promise<string[]> {
  const { keptFolders } = schemaFor(db);
  const rows = await execAll(db.select({ path: keptFolders.path, mac: keptFolders.mac }).from(keptFolders));
  const state = readState(baseDir);
  const changed: string[] = [];
  for (const { path, mac } of rows) {
    if (state[path] === mac && existsSync(join(baseDir, path))) continue;
    try {
      assertKeptPath(path);
      const row = await execGet(db.select().from(keptFolders).where(eq(keptFolders.path, path)));
      if (!row) continue;
      const zip = Buffer.from(row.data, 'base64');
      const expected = Buffer.from(sign(path, zip));
      const given = Buffer.from(row.mac);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        throw new Error('It was not signed with this MAYO_SECRET_KEY. Install the theme or plugin again.');
      }
      // Unpacked next to its place, then moved in: a request never sees half a theme.
      const target = join(baseDir, path);
      const staging = join(baseDir, '.mayo', `restore-${process.pid}-${Date.now()}`);
      rmSync(staging, { recursive: true, force: true });
      try {
        new AdmZip(zip).extractAllTo(staging, true); // refuses entries that point outside the folder
        rmSync(target, { recursive: true, force: true });
        mkdirSync(dirname(target), { recursive: true });
        renameSync(staging, target);
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      state[path] = row.mac;
      changed.push(path);
    } catch (err) {
      createLogger().error({ err, path }, 'A kept theme or plugin folder could not be restored');
    }
  }
  const kept = new Set(rows.map((r) => r.path));
  for (const path of Object.keys(state)) {
    if (kept.has(path)) continue;
    if (KEPT_PATH.test(path)) rmSync(join(baseDir, path), { recursive: true, force: true });
    delete state[path];
    changed.push(path);
  }
  if (changed.length > 0) {
    linkMayo(baseDir);
    writeState(baseDir, state);
  }
  return changed;
}
