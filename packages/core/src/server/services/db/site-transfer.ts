/**
 * @module services/db/site-transfer.ts
 * @description Move a finished site to another host in one file (HO14, task 23): `mayo site:export`
 * writes one ZIP holding the portable logical database backup (logical-backup.ts, no second format)
 * plus the uploads, themes and plugins folders, with a manifest of size and sha256 per part.
 * Sessions, tokens, licence keys, secret settings, pending jobs and other host-bound state never
 * travel: they are emptied out of the database copy on export and again on import, so a hand-made
 * file cannot smuggle them in either. User accounts (with their password hashes) do travel, or the
 * owner would be locked out of the moved site; two-factor, passkeys and app passwords do not.
 * `mayo site:import` checks the manifest before writing anything, rewrites the old site address to
 * the new one in the database copy, takes the usual pre-restore safety backup, restores database
 * and files, and re-keeps themes/plugins in the database on hosts that keep no files.
 * With MAYO_BACKUP_PASSPHRASE the whole ZIP is locked with the backup passphrase lock
 * (backup-crypto.ts) and the file ends in `.zip.enc`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import AdmZip from 'adm-zip';
import { getTableName } from 'drizzle-orm';
import { TABLE_KEYS, type DatabaseConnection } from '../../db/client.js';
import * as sqliteSchema from '../../db/schema.js';
import { isSecretSettingKey } from '../shared/secret-settings.js';
import { isPlainPluginSetting } from '../system/settings-transfer.js';
import { runDialectMigrations } from '../../db/migrate.js';
import { listBundleFiles } from './backup-manifest.js';
import { decryptBackupFile, encryptBackupFile, isEncryptedBackupFile } from './backup-crypto.js';
import { createLogicalBackup, restoreLogicalBackup } from './logical-backup.js';

export const SITE_TRANSFER_FORMAT = 'mayo-site-transfer';
/** Folders that travel. `config` and `.env` never do: they hold this host's secrets. */
export const SITE_TRANSFER_FOLDERS = ['uploads', 'themes', 'plugins'];

/**
 * Core tables (Drizzle keys) emptied in a transfer: sign-in state, one-time tokens, licence keys,
 * host-bound package copies (signed with the old host's secret key; the folders themselves travel
 * as files), pending work that would fire twice, and logs that name visitors of the old host.
 */
export const TRANSFER_STRIPPED_CORE_TABLES = new Set([
  'sessions', 'applicationPasswords', 'passkeys', 'userTotp', 'passwordResetTokens',
  'licences', 'keptFolders', 'backgroundJobs', 'webhookDeliveries', 'idempotencyKeys',
  'sharedState', 'notFoundLog', 'auditLog',
]);
/** Runtime tables emptied in a transfer: AI keys/settings (sealed with the old secret key),
 * pending AI proposals and payment deliveries, and the AI audit log. Orders and sequences travel. */
export const TRANSFER_STRIPPED_RUNTIME_TABLES = new Set([
  'mayo_ai_settings', 'mayo_ai_proposals', 'mayo_ai_audit', 'mayo_payment_outbox',
]);
/** Secret settings that are safety state, not secrets: a withdrawn package stays withdrawn. */
const KEPT_SECRET_SETTINGS = new Set(['marketplace_revocations', 'marketplace_revocations_issued_at']);
/** Private, not secret: work on posts (planned changes, assignments, reviews, unsaved text) and ordinary plugin settings belong to the site. */
const travels = (key: string): boolean =>
  KEPT_SECRET_SETTINGS.has(key.toLowerCase()) || /^post_(autosave|scheduled_change|assignment|review):/.test(key) || isPlainPluginSetting(key);

export class SiteTransferError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'SiteTransferError';
  }
}

export interface SiteTransferManifest {
  format: typeof SITE_TRANSFER_FORMAT;
  version: 1;
  createdAt: string;
  /** Origin the site was exported from (for the address rewrite), or null when unknown. */
  sourceUrl: string | null;
  encrypted: boolean;
  parts: Array<{ name: string; size: number; sha256: string }>;
  /** Rows removed per table while stripping, so the owner sees what did not travel. */
  stripped: Record<string, number>;
}

type Row = Record<string, unknown>;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** Normalises a site address to its origin (`https://example.com`), or null when unusable. */
export function siteOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** Rewrites every string in a row from the old origin to the new one (content, settings, menus). */
function rewriteRow(row: Row, from: string, to: string): Row {
  if (from === to) return row;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v.split(from).join(to);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(row) as Row;
}

/** One row after stripping: null drops the row (secret settings), otherwise the row to keep. */
function stripRow(section: 'core' | 'runtime', table: string, row: Row): Row | null {
  if (section === 'core' && table === 'siteSettings') {
    const key = String(row.key ?? '');
    if (isSecretSettingKey(key) && !travels(key)) return null;
  }
  if (section === 'core' && table === 'webhooks' && typeof row.secret === 'string') {
    // The signing secret belongs to the old host's receivers; a fresh one is made here and the
    // owner copies it to the receiver again. Never travel with the old value.
    return { ...row, secret: randomBytes(24).toString('hex'), previousSecret: null, previousSecretExpiresAt: null };
  }
  return row;
}

const coreSqlName = (key: string): string =>
  getTableName((sqliteSchema as unknown as Record<string, never>)[key] as Parameters<typeof getTableName>[0]);

/**
 * Streams a format-2 logical backup to a new file with transfer stripping and an optional address
 * rewrite applied, recomputing row counts and the checksum. Returns rows stripped per SQL table.
 */
export async function transformLogicalBackup(
  inPath: string,
  outPath: string,
  options: { rewriteFrom?: string | null; rewriteTo?: string | null } = {},
): Promise<Record<string, number>> {
  const from = siteOrigin(options.rewriteFrom);
  const to = siteOrigin(options.rewriteTo);
  const stripped: Record<string, number> = {};
  // Every core table is listed, empty ones too: the restore count check expects them all.
  const counts: Record<string, number> = Object.fromEntries(TABLE_KEYS.map((k) => [coreSqlName(k), 0]));
  const gzip = createGzip();
  const written = pipeline(gzip, createWriteStream(outPath, { mode: 0o600 }));
  written.catch(() => undefined);
  const hash = createHash('sha256');
  const writeLine = async (value: unknown) => {
    const line = `${JSON.stringify(value)}\n`;
    hash.update(line);
    if (!gzip.write(line)) await Promise.race([once(gzip, 'drain'), written]);
  };
  const input = createReadStream(inPath).pipe(createGunzip());
  let sawHeader = false;
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line) as Row;
      if (!sawHeader) {
        if (parsed.format !== 'mayo-logical-backup' || parsed.formatVersion !== 2) {
          throw new SiteTransferError('BAD_DATABASE', 'The database part is not a current Mayo logical backup.');
        }
        sawHeader = true;
        await writeLine(parsed);
        continue;
      }
      if (parsed.end === true) continue; // rewritten below with the new counts and checksum
      const section = typeof parsed.core === 'string' ? 'core' : 'runtime';
      const table = String(section === 'core' ? parsed.core : parsed.table);
      const sqlName = section === 'core' ? coreSqlName(table) : table;
      const rows = Array.isArray(parsed.rows) ? (parsed.rows as Row[]) : [];
      const dropAll =
        section === 'core' ? TRANSFER_STRIPPED_CORE_TABLES.has(table) : TRANSFER_STRIPPED_RUNTIME_TABLES.has(table);
      const kept: Row[] = [];
      for (const row of rows) {
        if (dropAll) continue;
        const clean = stripRow(section, table, row);
        if (clean) kept.push(from && to ? rewriteRow(clean, from, to) : clean);
      }
      if (kept.length !== rows.length) stripped[sqlName] = (stripped[sqlName] ?? 0) + (rows.length - kept.length);
      counts[sqlName] = (counts[sqlName] ?? 0) + kept.length;
      if (kept.length > 0) await writeLine(section === 'core' ? { core: table, rows: kept } : { table, rows: kept });
    }
    if (!sawHeader) throw new SiteTransferError('BAD_DATABASE', 'The database part is empty.');
    gzip.write(`${JSON.stringify({ end: true, tables: counts, sha256: hash.digest('hex') })}\n`);
    gzip.end();
    await written;
  } catch (err) {
    gzip.destroy();
    rmSync(outPath, { force: true });
    throw err;
  }
  return stripped;
}

function safeEntryName(name: string): boolean {
  return (
    name.length > 0 && name.length <= 1024 && !name.startsWith('/') && !name.includes('\\') &&
    !name.split('/').some((p) => p === '' || p === '.' || p === '..') && !/^[a-zA-Z]:/.test(name)
  );
}

/** Writes the one-file transfer ZIP (locked when a passphrase is given). */
export async function exportSiteTransfer(options: {
  conn: DatabaseConnection;
  siteDir: string;
  outFile: string;
  sourceUrl?: string | null;
  passphrase?: string;
  now?: Date;
}): Promise<{ file: string; manifest: SiteTransferManifest }> {
  const work = mkdtempSync(join(tmpdir(), 'mayo-site-export-'));
  try {
    const backup = await createLogicalBackup(options.conn, { backupsDir: work, prefix: 'site-transfer' });
    const cleanDb = join(work, 'database.json.gz');
    const stripped = await transformLogicalBackup(join(work, backup.fileName), cleanDb);
    const files = await listBundleFiles(options.siteDir, SITE_TRANSFER_FOLDERS);
    const zip = new AdmZip();
    const parts: SiteTransferManifest['parts'] = [];
    const add = (name: string, data: Buffer) => {
      zip.addFile(name, data);
      parts.push({ name, size: data.length, sha256: sha256(data) });
    };
    add('database.json.gz', readFileSync(cleanDb));
    for (const f of files) {
      // Dot files never travel (a stray .env or key file inside a folder stays behind).
      if (f.file.split('/').some((p) => p.startsWith('.'))) continue;
      add(`files/${f.file}`, readFileSync(resolve(options.siteDir, f.file)));
    }
    const manifest: SiteTransferManifest = {
      format: SITE_TRANSFER_FORMAT,
      version: 1,
      createdAt: (options.now ?? new Date()).toISOString(),
      sourceUrl: siteOrigin(options.sourceUrl),
      encrypted: Boolean(options.passphrase),
      parts,
      stripped,
    };
    zip.addFile('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
    const outFile = resolve(options.outFile);
    mkdirSync(dirname(outFile), { recursive: true });
    const plain = options.passphrase ? join(work, 'site.zip') : outFile;
    zip.writeZip(plain);
    if (options.passphrase) await encryptBackupFile(plain, outFile, options.passphrase);
    return { file: outFile, manifest };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const MAX_ENTRIES = 20_000;
const MAX_TOTAL_BYTES = 4 * 1024 ** 3;

interface OpenTransfer {
  manifest: SiteTransferManifest;
  entries: Map<string, Buffer>;
}

/** Reads and fully checks a transfer file; throws before anything is written when it is not whole. */
export async function checkSiteTransfer(file: string, passphrase?: string): Promise<SiteTransferManifest> {
  const { manifest } = await openSiteTransfer(file, passphrase);
  return manifest;
}

async function openSiteTransfer(file: string, passphrase?: string): Promise<OpenTransfer> {
  const path = resolve(file);
  if (!existsSync(path)) throw new SiteTransferError('NOT_FOUND', `No such file: ${path}`);
  const work = mkdtempSync(join(tmpdir(), 'mayo-site-open-'));
  try {
    let zipPath = path;
    if (isEncryptedBackupFile(path)) {
      if (!passphrase) throw new SiteTransferError('NEEDS_PASSPHRASE', 'This transfer file is locked: set MAYO_BACKUP_PASSPHRASE.');
      zipPath = join(work, 'site.zip');
      await decryptBackupFile(path, zipPath, passphrase);
    }
    const zip = new AdmZip(zipPath);
    const all = zip.getEntries().filter((e) => !e.isDirectory);
    if (all.length === 0 || all.length > MAX_ENTRIES) {
      throw new SiteTransferError('BAD_FILE', `This file holds ${all.length} parts; a site transfer holds 1 to ${MAX_ENTRIES}.`);
    }
    let declared = 0;
    for (const e of all) {
      if (!safeEntryName(e.entryName)) throw new SiteTransferError('UNSAFE_PATH', `Part "${e.entryName}" points outside the site folder.`);
      if (((e.header.attr >>> 16) & 0o170000) === 0o120000) {
        throw new SiteTransferError('UNSAFE_PATH', `Part "${e.entryName}" is a symbolic link; links never travel.`);
      }
      declared += e.header.size >>> 0;
      if (declared > MAX_TOTAL_BYTES) throw new SiteTransferError('TOO_LARGE', 'This transfer file unpacks to more than 4 GB.');
    }
    const manifestEntry = all.find((e) => e.entryName === 'manifest.json');
    if (!manifestEntry) throw new SiteTransferError('BAD_FILE', 'This is not a Mayo site transfer file (manifest.json is missing).');
    let manifest: SiteTransferManifest;
    try {
      manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as SiteTransferManifest;
    } catch {
      throw new SiteTransferError('BAD_FILE', 'The transfer manifest cannot be read.');
    }
    if (manifest.format !== SITE_TRANSFER_FORMAT || manifest.version !== 1 || !Array.isArray(manifest.parts)) {
      throw new SiteTransferError('BAD_FILE', 'The transfer manifest has an unknown format.');
    }
    const byName = new Map(all.map((e) => [e.entryName, e]));
    const entries = new Map<string, Buffer>();
    for (const part of manifest.parts) {
      if (!safeEntryName(part.name) || (part.name !== 'database.json.gz' && !part.name.startsWith('files/'))) {
        throw new SiteTransferError('UNSAFE_PATH', `Manifest part "${part.name}" is not a database or site file.`);
      }
      const entry = byName.get(part.name);
      if (!entry) throw new SiteTransferError('DAMAGED', `Part "${part.name}" is missing from the file.`);
      const data = entry.getData();
      if (data.length !== part.size || sha256(data) !== part.sha256) {
        throw new SiteTransferError('DAMAGED', `Part "${part.name}" does not match its manifest size or sha256.`);
      }
      entries.set(part.name, data);
    }
    if (!entries.has('database.json.gz')) throw new SiteTransferError('BAD_FILE', 'The transfer file has no database part.');
    const extra = all.filter((e) => e.entryName !== 'manifest.json' && !entries.has(e.entryName));
    if (extra.length > 0) throw new SiteTransferError('BAD_FILE', `The file holds parts the manifest does not list: ${extra[0]!.entryName}`);
    return { manifest, entries };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Imports a checked transfer file: strips again, rewrites the address, restores the database
 * (with its pre-restore safety backup) and the files, then re-keeps packages on db-store hosts.
 * The caller decides the overwrite question (CLI `--yes`); this function always replaces.
 */
export async function importSiteTransfer(options: {
  conn: DatabaseConnection;
  siteDir: string;
  backupsDir: string;
  file: string;
  passphrase?: string;
  targetUrl?: string | null;
}): Promise<{ manifest: SiteTransferManifest; files: number; safetyBackup: string; stripped: Record<string, number> }> {
  const { manifest, entries } = await openSiteTransfer(options.file, options.passphrase);
  // A new host's database may still be empty: the tables come first.
  await runDialectMigrations(options.conn);
  mkdirSync(options.backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rawName = `site-import-${stamp}-${randomBytes(3).toString('hex')}.json.gz`;
  const cleanName = `site-import-clean-${stamp}-${randomBytes(3).toString('hex')}.json.gz`;
  writeFileSync(join(options.backupsDir, rawName), entries.get('database.json.gz')!, { mode: 0o600 });
  let stripped: Record<string, number>;
  try {
    stripped = await transformLogicalBackup(join(options.backupsDir, rawName), join(options.backupsDir, cleanName), {
      rewriteFrom: manifest.sourceUrl,
      rewriteTo: options.targetUrl,
    });
  } finally {
    rmSync(join(options.backupsDir, rawName), { force: true });
  }
  const restored = await restoreLogicalBackup(options.conn, { fileName: cleanName, backupsDir: options.backupsDir });
  rmSync(join(options.backupsDir, cleanName), { force: true });

  let files = 0;
  const packageFolders = new Set<string>();
  for (const [name, data] of entries) {
    if (!name.startsWith('files/')) continue;
    const rel = name.slice('files/'.length);
    const dest = resolve(options.siteDir, rel);
    const inside = relative(resolve(options.siteDir), dest);
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
      throw new SiteTransferError('UNSAFE_PATH', `Part "${name}" points outside the site folder.`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    const tmp = `${dest}.part-${randomBytes(3).toString('hex')}`;
    writeFileSync(tmp, data);
    renameSync(tmp, dest);
    files++;
    const [folder, slug] = rel.split('/');
    if ((folder === 'themes' || folder === 'plugins') && slug && /^[a-z0-9-]+$/.test(slug)) {
      packageFolders.add(`${folder}/${slug}`);
    }
  }
  // On a host that keeps no files the restored folders must be kept in the database, signed with
  // this host's secret key, or the next copy of Mayo would not see them.
  const { keepFolders, packagesInDatabase } = await import('../shared/kept-folders.js');
  if (packagesInDatabase() && packageFolders.size > 0) {
    await keepFolders(options.conn.db, [...packageFolders].sort(), options.siteDir);
  }
  return { manifest, files, safetyBackup: restored.safetyBackup.fileName, stripped };
}

/** True when the target already holds a site worth protecting (any user or any post/page). */
export async function targetHasContent(conn: DatabaseConnection): Promise<boolean> {
  const { sqlFor } = await import('../schema/model-service.js');
  const sql = sqlFor(conn);
  for (const table of ['users', 'posts']) {
    try {
      const [row] = await sql.all(`SELECT COUNT(*) AS n FROM ${table}`);
      if (Number(row?.n ?? 0) > 0) return true;
    } catch {
      // table not created yet: an empty, uninstalled site
    }
  }
  return false;
}

export function transferFileSize(file: string): number {
  return statSync(resolve(file)).size;
}

