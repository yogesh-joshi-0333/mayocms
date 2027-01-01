/**
 * @module services/marketplace/marketplace-service.ts
 * @description Plugin & Theme Marketplace catalog client, semver update checker,
 * SHA-256 verified ZIP downloader, and atomic installer/updater.
 */

import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { getEnvConfig } from '../../config/env.js';
import {
  deactivatePluginRuntime,
  getCustomPluginsDir,
  installPluginFromZip,
  syncPluginsWithDatabase,
} from '../plugins/plugin-loader.js';
import { isPrivateOrReservedIp, pinnedRequest, resolvePublicAddress } from '../plugins/plugin-http.js';
import { getThemesRootDir, installThemeFromZip, listInstalledThemes } from '../themes/theme-service.js';
import { canBuildThemes } from '../themes/astro-theme-builder.js';
import { getTrustedMarketplaceKeys, verifyCatalogEntry, verifyPackageSignature } from './package-signing.js';
import { stripAllTags } from '../content/html-sanitizer.js';
import { getLicence, removeStoredLicence, saveLicence } from './licences.js';
import { getMayoVersion } from '../../config/version.js';
import { assertPackagesAreKept, ZipSecurityError } from '../shared/zip-utils.js';
import { isMayoRange, satisfiesMayo } from '../shared/mayo-range.js';

/** The trusted key id an item claims to be signed by, or null when it would install unsigned. */
export function claimedSigner(item: MarketplaceItem): string | null {
  if (!item.signature || !item.publisherKeyId) return null;
  const env = getEnvConfig();
  return getTrustedMarketplaceKeys(env.MAYO_MARKETPLACE_KEYS, env.MARKETPLACE_URL).has(item.publisherKeyId) ? item.publisherKeyId : null;
}

export const MarketplaceItemSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['plugin', 'theme']),
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(30),
  description: z.string().optional().default(''),
  author: z.string().optional().default('Community'),
  downloadUrl: z.string().url(),
  sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  // Base64 Ed25519 signature over the raw package bytes, by the key named in publisherKeyId.
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/).optional(),
  /**
   * A theme only: the same release already built, for hosts that cannot build Astro themes. Used instead of
   * downloadUrl when this host cannot build. Covered by metaSignature; its own signature is by publisherKeyId.
   */
  compiled: z
    .object({
      downloadUrl: z.string().url(),
      sha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
      signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/).optional(),
    })
    .optional(),
  publisherKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  // Base64 Ed25519 signature over the whole entry (price, buy link, name, permissions, download address ...).
  metaSignature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/).optional(),
  permissions: z.array(z.string()).optional().default([]),
  /** 'free' or a display price such as '$29'. A paid item needs a licence key from its store. */
  price: z.string().max(20).optional().default('free'),
  /** Where to buy a paid item. */
  buyUrl: z.string().url().startsWith('https://').optional(),
  /** Short labels shown on the card, e.g. ['free', 'astro', 'business']. */
  tags: z.array(z.string().max(30)).max(10).optional().default([]),
  /** Optional preview image (https) shown on the card. */
  screenshotUrl: z.string().url().optional(),
  /** Optional live demo (https only). Covered by the entry signature like every other field. */
  demoUrl: z.string().url().startsWith('https://').max(300).optional(),
  /** Mayo versions this release runs on, e.g. ">=0.2.0" (same syntax as plugin.json/theme.json "mayo"). */
  mayo: z.string().max(60).optional(),
  /** Versions the publisher or reviewers withdrew (security or data-loss bug). The listed `version` may be one. */
  yankedVersions: z.array(z.string().max(30)).max(200).optional().default([]),
  /** Short plain-text reason shown next to the yank warning. */
  yankedReason: z.string().max(200).optional(),
}).superRefine((item, ctx) => {
  if (!item.compiled) return;
  if (item.kind !== 'theme') {
    ctx.addIssue({ code: 'custom', path: ['compiled'], message: 'only a theme can carry a compiled ZIP' });
  }
  // A signed source with an unsigned compiled ZIP would install unsigned code on a host that cannot build.
  if (item.signature && !item.compiled.signature) {
    ctx.addIssue({ code: 'custom', path: ['compiled', 'signature'], message: 'a signed theme needs a signed compiled ZIP' });
  }
});

export const MarketplaceCatalogSchema = z.object({
  items: z.array(MarketplaceItemSchema),
});

/** Most catalogue entries one response may carry; entries past the cap are dropped and counted. */
export const MAX_CATALOG_ITEMS = 2000;

export interface ParsedCatalog {
  items: MarketplaceItem[];
  /** Entries dropped because they did not validate (or past MAX_CATALOG_ITEMS). */
  dropped: number;
}

/**
 * Parses a catalogue document entry by entry (task 19): one bad entry — a newer field this Mayo
 * does not understand, a broken compiled-ZIP block, a malformed slug — is dropped and counted,
 * instead of failing the whole catalogue and hiding every good entry with it. A document that is
 * not an object with an items array at all is still refused whole. Dropped entries are never
 * installed from: install looks the slug up in the parsed items, so a dropped entry is invisible.
 */
export function parseCatalogDocument(raw: unknown): ParsedCatalog {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { items?: unknown }).items)) {
    throw new MarketplaceError('INVALID_CATALOG', 'Invalid marketplace catalog response.', 502);
  }
  const rawItems = (raw as { items: unknown[] }).items;
  const items: MarketplaceItem[] = [];
  let dropped = Math.max(0, rawItems.length - MAX_CATALOG_ITEMS);
  const seen = new Set<string>();
  for (const entry of rawItems.slice(0, MAX_CATALOG_ITEMS)) {
    const parsed = MarketplaceItemSchema.safeParse(entry);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    // A duplicated slug+kind would make install/update ambiguous: keep the first, drop the rest.
    const key = `${parsed.data.kind}:${parsed.data.slug}`;
    if (seen.has(key)) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    items.push(parsed.data);
  }
  return { items, dropped };
}

export type MarketplaceItem = z.infer<typeof MarketplaceItemSchema>;

export interface UpdateCheckResult {
  slug: string;
  kind: 'plugin' | 'theme';
  name: string;
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  /** Set when a newer release exists but needs a newer Mayo; updateAvailable is then false. */
  incompatible?: string;
  /** Set when the installed version was yanked from the catalogue: a warning for the admin. */
  yanked?: string;
  downloadUrl: string;
  sha256?: string;
}

/**
 * A sentence for the admin when this catalogue release can't run on this Mayo, or null when it fits (or declares
 * nothing). A range this Mayo can't read counts as unfit, so one newer catalogue entry never breaks the whole list.
 */
export function catalogIncompatibility(item: Pick<MarketplaceItem, 'name' | 'mayo'>): string | null {
  if (!item.mayo || (isMayoRange(item.mayo) && satisfiesMayo(item.mayo))) return null;
  return `${item.name} needs Mayo ${item.mayo}; this site runs ${getMayoVersion()}.`;
}

/** Whether the catalogue says this version was withdrawn. */
export function isYanked(item: Pick<MarketplaceItem, 'yankedVersions'>, version: string): boolean {
  return (item.yankedVersions ?? []).includes(version);
}

/** A warning sentence for an installed version that was yanked, or null. */
export function yankWarning(item: Pick<MarketplaceItem, 'name' | 'yankedVersions' | 'yankedReason' | 'version'>, installedVersion: string): string | null {
  if (!isYanked(item, installedVersion)) return null;
  const why = item.yankedReason ? ` Reason: ${stripAllTags(item.yankedReason)}` : '';
  const next = isYanked(item, item.version) ? ' No safe release is available yet.' : ` Update to ${item.version}.`;
  return `${item.name} ${installedVersion} was withdrawn.${why}${next}`;
}

/** Whether the catalogue release is an update this site can install. */
export function updateStatus(remote: MarketplaceItem, installedVersion: string): { updateAvailable: boolean; incompatible?: string; yanked?: string } {
  const newer = compareSemver(remote.version, installedVersion) > 0;
  const unfit = newer ? catalogIncompatibility(remote) : null;
  const yanked = yankWarning(remote, installedVersion) ?? undefined;
  const available = newer && !isYanked(remote, remote.version);
  return unfit ? { updateAvailable: false, incompatible: unfit, yanked } : { updateAvailable: available, yanked };
}

export class MarketplaceError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number = 400) {
    super(message);
    this.name = 'MarketplaceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Semver precedence (semver.org §11): `1.0.0-rc.1 < 1.0.0`, numeric pre-release parts compare as numbers,
 * build metadata (`+...`) is ignored. A leading `v` is allowed. Missing parts count as 0.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre] = v.trim().replace(/^v/i, '').split('+')[0]!.split(/-(.*)/s);
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre ? pre.split('.') : [] };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa.nums[i] ?? 0;
    const vb = pb.nums[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  // A version without a pre-release tag ranks above the same version with one.
  if (!pa.pre.length || !pb.pre.length) return Math.sign(pb.pre.length - pa.pre.length);
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d) return Math.sign(d);
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * The signature covers the package's bytes only, so check that the package really is the one the catalogue entry
 * names: its own manifest must carry the same slug and version. Otherwise another package signed by the same
 * publisher, or an older signed version, could be installed under a newer entry. A package without a readable
 * manifest is left to the installer, which reports it.
 */
export function assertPackageMatchesCatalog(buf: Buffer, item: { slug: string; version: string }, kind: 'plugin' | 'theme'): void {
  const manifestName = kind === 'plugin' ? 'plugin.json' : 'theme.json';
  let manifest: { slug?: unknown; version?: unknown } | null = null;
  try {
    const entries = new AdmZip(buf)
      .getEntries()
      .filter((e) => !e.isDirectory && (e.entryName === manifestName || e.entryName.endsWith(`/${manifestName}`)))
      .sort((a, b) => a.entryName.split('/').length - b.entryName.split('/').length);
    if (entries[0]) manifest = JSON.parse(entries[0].getData().toString('utf8')) as { slug?: unknown; version?: unknown };
  } catch {
    return;
  }
  if (!manifest || typeof manifest !== 'object') return;
  if (manifest.slug !== item.slug || manifest.version !== item.version) {
    throw new MarketplaceError(
      'PACKAGE_MISMATCH',
      `The downloaded package is ${String(manifest.slug)} ${String(manifest.version)}, not ${item.slug} ${item.version} as listed. It was not installed.`,
      400
    );
  }
}

/** The version of an installed plugin or theme from its own manifest, or null when it is not installed. */
export function installedPackageVersion(baseDir: string, kind: 'plugin' | 'theme', slug: string): string | null {
  const file =
    kind === 'plugin' ? join(getCustomPluginsDir(baseDir), slug, 'plugin.json') : join(getThemesRootDir(baseDir), slug, 'theme.json');
  try {
    const version = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/**
 * Security follow-up F16: an older (still validly signed) version must not replace a newer installed one, or a
 * catalogue could roll a site back to a release with a known hole. Going back needs an explicit allowDowngrade.
 */
export function assertNotDowngrade(installedVersion: string | null, catalogVersion: string, allowDowngrade = false): void {
  if (!installedVersion || allowDowngrade) return;
  if (compareSemver(catalogVersion, installedVersion) < 0) {
    throw new MarketplaceError(
      'DOWNGRADE_REFUSED',
      `Version ${installedVersion} is installed; the marketplace offers the older ${catalogVersion}. It was not installed.`,
      409
    );
  }
}

/** The catalogue address must be https, except on this computer (development and tests). */
function assertSecureRegistryUrl(raw: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MarketplaceError('INSECURE_MARKETPLACE_URL', 'MARKETPLACE_URL is not a valid address.', 400);
  }
  const onThisComputer = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && onThisComputer)) {
    throw new MarketplaceError('INSECURE_MARKETPLACE_URL', 'MARKETPLACE_URL must start with https:// (plain http is only allowed for localhost).', 400);
  }
}

export async function fetchMarketplaceCatalog(
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<MarketplaceItem[]> {
  const doc = await fetchCatalogDocument(options);
  return doc.items;
}

/** The catalogue plus its raw JSON (so signed extras such as the revocation list can be read). */
export async function fetchCatalogDocument(
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<{ items: MarketplaceItem[]; dropped: number; raw: Record<string, unknown>; registryUrl: string }> {
  const url = options.registryUrl ?? getEnvConfig().MARKETPLACE_URL;
  const fetchImpl = options.fetchFn ?? fetch;
  assertSecureRegistryUrl(url);

  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mayo-Marketplace/1.0' },
      signal: AbortSignal.timeout(10_000),
      // A catalogue that redirects is not followed: a redirect could lead somewhere the owner never chose.
      redirect: 'error',
    });
  } catch {
    // DNS failure, offline, refused connection or timeout: not a server bug.
    throw new MarketplaceError(
      'MARKETPLACE_UNAVAILABLE',
      'The marketplace could not be reached. Check the internet connection and MARKETPLACE_URL, then try again.',
      502
    );
  }
  if (!res.ok) {
    throw new MarketplaceError(
      'MARKETPLACE_UNAVAILABLE',
      `Marketplace registry returned HTTP ${res.status}.`,
      502
    );
  }

  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new MarketplaceError('INVALID_CATALOG', 'Invalid marketplace catalog response.', 502);
  }
  const parsed = parseCatalogDocument(raw);
  const items = withoutForgedEntries(parsed.items, url);
  return {
    items,
    // Forged entries count as dropped too: the admin is told some entries were left out.
    dropped: parsed.dropped + (parsed.items.length - items.length),
    raw: raw as Record<string, unknown>,
    registryUrl: url,
  };
}

/**
 * An entry that carries its own signature must verify against a trusted key, or it is dropped: someone changed its
 * price, buy link or permissions on the way. Entries without one are still listed (their package signature or hash
 * is checked at install), so a store can adopt entry signing step by step.
 */
export function withoutForgedEntries(items: MarketplaceItem[], registryUrl: string): MarketplaceItem[] {
  const env = getEnvConfig();
  const keys = getTrustedMarketplaceKeys(env.MAYO_MARKETPLACE_KEYS, registryUrl);
  return items.filter((item) => {
    if (!item.metaSignature) return true;
    const key = item.publisherKeyId ? keys.get(item.publisherKeyId) : undefined;
    return !!key && verifyCatalogEntry(item as unknown as Record<string, unknown>, item.metaSignature, key);
  });
}

export async function checkInstalledUpdates(
  db: MayoDB,
  baseDir: string,
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<UpdateCheckResult[]> {
  const catalog = await fetchMarketplaceCatalog(options);
  const catalogMap = new Map(catalog.map((item) => [`${item.kind}:${item.slug}`, item]));

  const results: UpdateCheckResult[] = [];
  for (const plugin of await syncPluginsWithDatabase(db, baseDir)) {
    const remote = catalogMap.get(`plugin:${plugin.manifest.slug}`);
    if (!remote) continue;
    results.push({
      slug: plugin.manifest.slug,
      kind: 'plugin',
      name: plugin.manifest.name,
      installedVersion: plugin.manifest.version,
      latestVersion: remote.version,
      ...updateStatus(remote, plugin.manifest.version),
      downloadUrl: remote.downloadUrl,
      sha256: remote.sha256,
    });
  }

  for (const theme of await listInstalledThemes(db, baseDir)) {
    const remote = catalogMap.get(`theme:${theme.slug}`);
    if (!remote) continue;
    results.push({
      slug: theme.slug,
      kind: 'theme',
      name: theme.name,
      installedVersion: theme.version,
      latestVersion: remote.version,
      ...updateStatus(remote, theme.version),
      downloadUrl: remote.downloadUrl,
      sha256: remote.sha256,
    });
  }

  return results;
}

const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

/** The body of a download, read only up to the limit: a long body or a false length does not fill the memory. */
async function readCapped(res: Response): Promise<Buffer> {
  const tooLarge = () => new MarketplaceError('PACKAGE_TOO_LARGE', 'Downloaded package exceeds 25 MB limit.', 400);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_PACKAGE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PACKAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

const isPaid = (item: MarketplaceItem) => (item.price ?? 'free').trim().toLowerCase() !== 'free';
/** What the store knows a site by: the host of SITE_URL. */
const siteName = () => new URL(getEnvConfig().SITE_URL).host;

/**
 * A licence key is only ever sent to the catalog's own origin, so no catalog entry can have it posted
 * to another host.
 */
function assertStoreUrl(item: MarketplaceItem, registryUrl: string): void {
  if (new URL(item.downloadUrl).origin !== new URL(registryUrl).origin) {
    throw new MarketplaceError('UNSAFE_DOWNLOAD_URL', 'A paid package must be downloaded from the marketplace itself.', 400);
  }
}

const STORE_ERRORS = new Set(['LICENCE_INVALID', 'LICENCE_SITE_LIMIT', 'LICENCE_UPDATES_EXPIRED', 'LICENCE_REVOKED', 'STORE_UNAVAILABLE']);

/** The store's own refusal, passed on with a known code and a short plain-text message. */
function storeError(status: number, body: { error?: { code?: unknown; message?: unknown } } | null): MarketplaceError {
  const code = String(body?.error?.code ?? '');
  if (!STORE_ERRORS.has(code)) return new MarketplaceError('DOWNLOAD_FAILED', `Failed to download package (HTTP ${status}).`, 502);
  const message = stripAllTags(String(body?.error?.message ?? 'The store refused this licence.')).slice(0, 200);
  return new MarketplaceError(code, message, status >= 400 && status < 500 ? status : 502);
}

/** Forgets a licence key and tells the store this site no longer uses it. */
export async function removeLicence(
  db: MayoDB,
  slug: string,
  kind: 'plugin' | 'theme',
  baseDir: string,
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<{ released: boolean }> {
  const registryUrl = options.registryUrl ?? getEnvConfig().MARKETPLACE_URL;
  const stored = await getLicence(db, baseDir, kind, slug, registryUrl);
  if (!stored) {
    await removeStoredLicence(db, baseDir, kind, slug); // also a row that can no longer be opened
    return { released: false };
  }
  let released = false;
  try {
    const item = (await fetchMarketplaceCatalog(options)).find((e) => e.slug === slug && e.kind === kind);
    if (item) {
      assertStoreUrl(item, registryUrl);
      const res = await (options.fetchFn ?? fetch)(item.downloadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mayo-Marketplace/1.0' },
        body: JSON.stringify({ action: 'deactivate', licence: stored.key, slug, site: stored.site }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      released = res.ok;
    }
  } catch {
    // The key is removed here even when the store cannot be reached.
  }
  await removeStoredLicence(db, baseDir, kind, slug);
  return { released };
}

export async function installOrUpdateFromMarketplace(
  db: MayoDB,
  slug: string,
  kind: 'plugin' | 'theme',
  baseDir: string,
  options: { registryUrl?: string; fetchFn?: typeof fetch; lookup?: (hostname: string) => Promise<Array<{ address: string; family?: number }>>; licenceKey?: string; allowDowngrade?: boolean; allowServerCode?: boolean } = {}
): Promise<{ slug: string; kind: 'plugin' | 'theme'; version: string; requiresConsent: boolean; signedBy: string | null }> {
  try {
    assertPackagesAreKept(kind);
  } catch (err) {
    throw err instanceof ZipSecurityError ? new MarketplaceError(err.code, err.message, err.httpStatus) : err;
  }
  const doc = await fetchCatalogDocument(options);
  // A withdrawn package must not install or update, even while the catalogue still lists it.
  // The fresh signed list from this same catalogue is applied first (it also switches off an
  // installed copy), then the saved list decides. Dynamic import: revocations reads the catalogue.
  const { applyRevocations, findRevocation, verifiedRevocationList } = await import('./revocations.js');
  const fresh = verifiedRevocationList(doc.raw, doc.registryUrl);
  if (fresh) await applyRevocations(db, fresh.revocations, fresh.issuedAt);
  let item = doc.items.find((entry) => entry.slug === slug && entry.kind === kind);
  if (!item) {
    throw new MarketplaceError('PACKAGE_NOT_FOUND', `${kind} '${slug}' not found in marketplace.`, 404);
  }
  // A host without build tools takes the ready-built ZIP; everywhere else the normal download is used, as before.
  if (kind === 'theme' && item.compiled && !(await canBuildThemes())) {
    const { compiled } = item;
    item = { ...item, downloadUrl: compiled.downloadUrl, sha256: compiled.sha256, signature: compiled.signature };
  }
  // A real database always answers here; a failure to read the saved list stops the install.
  const revoked = typeof db?.select === 'function' ? await findRevocation(db, slug, item.version, kind) : null;
  if (revoked) {
    throw new MarketplaceError(
      'PACKAGE_REVOKED',
      `${item.name} ${item.version} was withdrawn by the marketplace and cannot be installed. ${stripAllTags(revoked.reason)}`,
      409,
    );
  }
  const unfit = catalogIncompatibility(item);
  if (unfit) throw new MarketplaceError('INCOMPATIBLE_MAYO', unfit, 409);
  if (isYanked(item, item.version)) {
    throw new MarketplaceError('VERSION_YANKED', `${item.name} ${item.version} was withdrawn${item.yankedReason ? `: ${stripAllTags(item.yankedReason)}` : '.'}`, 409);
  }
  assertNotDowngrade(installedPackageVersion(baseDir, kind, slug), item.version, options.allowDowngrade);
  const registryUrl = options.registryUrl ?? getEnvConfig().MARKETPLACE_URL;
  let licence: string | null = null;
  if (isPaid(item)) {
    assertStoreUrl(item, registryUrl);
    licence = options.licenceKey ?? (await getLicence(db, baseDir, kind, slug, registryUrl))?.key ?? null;
    if (!licence) throw new MarketplaceError('LICENCE_REQUIRED', `${item.name} is a paid ${kind}. Enter your licence key to install it.`, 402);
  }

  const registryParsed = new URL(registryUrl);
  const isLocalTestRegistry =
    registryParsed.hostname === '127.0.0.1' || registryParsed.hostname === 'localhost';
  if (!isLocalTestRegistry) {
    const dlParsed = new URL(item.downloadUrl);
    const dlHost = dlParsed.hostname.toLowerCase();
    if (
      dlParsed.protocol !== 'https:' ||
      dlHost === 'localhost' ||
      dlHost.endsWith('.local') ||
      isPrivateOrReservedIp(dlHost)
    ) {
      throw new MarketplaceError(
        'UNSAFE_DOWNLOAD_URL',
        'Marketplace package downloadUrl must use HTTPS and a public host.',
        400
      );
    }
  }

  const reqHeaders: Record<string, string> = licence
    ? { 'Content-Type': 'application/json', 'User-Agent': 'Mayo-Marketplace/1.0' }
    : { 'User-Agent': 'Mayo-Marketplace/1.0' };
  const reqBody = licence ? JSON.stringify({ licence, slug, site: siteName() }) : undefined;

  let status: number;
  let buf: Buffer;
  let errorBody: { error?: { code?: unknown; message?: unknown } } | null = null;

  if ((options.fetchFn && !options.lookup) || isLocalTestRegistry) {
    // Test injection or a localhost test registry: use the provided/plain fetch.
    const fetchImpl = options.fetchFn ?? fetch;
    let res: Response;
    try {
      res = await fetchImpl(item.downloadUrl, {
        ...(licence ? { method: 'POST', headers: reqHeaders, body: reqBody } : { headers: reqHeaders }),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new MarketplaceError('DOWNLOAD_FAILED', 'Failed to download package (network error or redirect).', 502);
    }
    status = res.status;
    if (res.ok) {
      if (licence) await saveLicence(db, baseDir, kind, slug, { key: licence, origin: new URL(registryUrl).origin, site: siteName() });
      buf = await readCapped(res);
    } else {
      errorBody = (await res.json().catch(() => null)) as typeof errorBody;
      buf = Buffer.alloc(0);
    }
  } else {
    // Real download: resolve the host once, reject private/reserved addresses, and PIN the
    // connection to that exact vetted IP so a second DNS answer cannot redirect it to an internal
    // host (DNS rebinding). The licence key in the POST body only ever reaches the pinned address.
    let pinned;
    try {
      pinned = await resolvePublicAddress(new URL(item.downloadUrl).hostname, options.lookup);
    } catch {
      throw new MarketplaceError('UNSAFE_DOWNLOAD_URL', 'Marketplace package downloadUrl must point to a public host.', 400);
    }
    let r;
    try {
      r = await pinnedRequest(new URL(item.downloadUrl), pinned, {
        method: licence ? 'POST' : 'GET',
        headers: reqHeaders,
        body: reqBody,
        maxBytes: MAX_PACKAGE_BYTES,
        deadlineMs: 30_000,
      });
    } catch {
      throw new MarketplaceError('DOWNLOAD_FAILED', 'Failed to download package (network error, redirect or over the size limit).', 502);
    }
    status = r.status;
    if (status >= 200 && status < 300) {
      if (licence) await saveLicence(db, baseDir, kind, slug, { key: licence, origin: new URL(registryUrl).origin, site: siteName() });
      buf = r.raw;
    } else {
      try { errorBody = JSON.parse(r.body) as typeof errorBody; } catch { errorBody = null; }
      buf = Buffer.alloc(0);
    }
  }

  if (status < 200 || status >= 300) {
    if (licence) throw storeError(status, errorBody);
    throw new MarketplaceError('DOWNLOAD_FAILED', `Failed to download package (HTTP ${status}).`, 502);
  }

  if (item.sha256) {
    const actualHash = createHash('sha256').update(buf).digest('hex');
    if (actualHash !== item.sha256.toLowerCase()) {
      throw new MarketplaceError(
        'CHECKSUM_MISMATCH',
        'Downloaded package failed SHA-256 integrity verification.',
        400
      );
    }
  }

  // With trusted keys, every install needs a valid signature from one of them. The official Mayo
  // catalog always has Mayo's built-in key; a custom catalog without MAYO_MARKETPLACE_KEYS stays
  // hash-only and is reported as unsigned (signedBy: null).
  const trustedKeys = getTrustedMarketplaceKeys(getEnvConfig().MAYO_MARKETPLACE_KEYS, registryUrl);
  let signedBy: string | null = null;
  if (trustedKeys.size > 0) {
    if (!item.signature || !item.publisherKeyId) {
      throw new MarketplaceError('SIGNATURE_REQUIRED', 'This site only installs signed marketplace packages.', 400);
    }
    const key = trustedKeys.get(item.publisherKeyId);
    if (!key) {
      throw new MarketplaceError('UNTRUSTED_PUBLISHER', `Publisher key '${item.publisherKeyId}' is not trusted by this site.`, 400);
    }
    if (!verifyPackageSignature(buf, item.signature, key)) {
      throw new MarketplaceError('INVALID_SIGNATURE', 'Downloaded package failed signature verification.', 400);
    }
    signedBy = item.publisherKeyId;
  }

  assertPackageMatchesCatalog(buf, item, kind);

  if (kind === 'plugin') {
    const installed = await installPluginFromZip(db, buf, baseDir);
    await deactivatePluginRuntime(installed.manifest.slug);
      return {
      slug: installed.manifest.slug,
      kind: 'plugin',
      version: installed.manifest.version,
      requiresConsent: true,
      signedBy,
    };
  }

  const theme = await installThemeFromZip(db, buf, baseDir, { allowServerCode: options.allowServerCode ?? true, signedBy });
  return {
    slug: theme.slug,
    kind: 'theme',
    version: theme.version,
    requiresConsent: false,
    signedBy,
  };
}
