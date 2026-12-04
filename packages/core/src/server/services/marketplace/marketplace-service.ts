/**
 * @module services/marketplace/marketplace-service.ts
 * @description Plugin & Theme Marketplace catalog client, semver update checker,
 * SHA-256 verified ZIP downloader, and atomic installer/updater.
 */

import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { MayoDB } from '../../db/client.js';
import { getEnvConfig } from '../../config/env.js';
import {
  deactivatePluginRuntime,
  installPluginFromZip,
  syncPluginsWithDatabase,
} from '../plugins/plugin-loader.js';
import { assertResolvesToPublicHost, isPrivateOrReservedIp } from '../plugins/plugin-http.js';
import { installThemeFromZip, listInstalledThemes } from '../themes/theme-service.js';
import { getTrustedMarketplaceKeys, verifyPackageSignature } from './package-signing.js';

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
  publisherKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  permissions: z.array(z.string()).optional().default([]),
  /** 'free' or a display price such as '$29'. Paid items cannot be installed yet (no licence keys). */
  price: z.string().max(20).optional().default('free'),
  /** Short labels shown on the card, e.g. ['free', 'astro', 'business']. */
  tags: z.array(z.string().max(30)).max(10).optional().default([]),
  /** Optional preview image (https) shown on the card. */
  screenshotUrl: z.string().url().optional(),
});

export const MarketplaceCatalogSchema = z.object({
  items: z.array(MarketplaceItemSchema),
});

export type MarketplaceItem = z.infer<typeof MarketplaceItemSchema>;

export interface UpdateCheckResult {
  slug: string;
  kind: 'plugin' | 'theme';
  name: string;
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  downloadUrl: string;
  sha256?: string;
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

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function fetchMarketplaceCatalog(
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<MarketplaceItem[]> {
  const url = options.registryUrl ?? getEnvConfig().MARKETPLACE_URL;
  const fetchImpl = options.fetchFn ?? fetch;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mayo-Marketplace/1.0' },
      signal: AbortSignal.timeout(10_000),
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
  const parsed = MarketplaceCatalogSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MarketplaceError('INVALID_CATALOG', 'Invalid marketplace catalog response.', 502);
  }
  return parsed.data.items;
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
      updateAvailable: compareSemver(remote.version, plugin.manifest.version) > 0,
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
      updateAvailable: compareSemver(remote.version, theme.version) > 0,
      downloadUrl: remote.downloadUrl,
      sha256: remote.sha256,
    });
  }

  return results;
}

const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

export async function installOrUpdateFromMarketplace(
  db: MayoDB,
  slug: string,
  kind: 'plugin' | 'theme',
  baseDir: string,
  options: { registryUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<{ slug: string; kind: 'plugin' | 'theme'; version: string; requiresConsent: boolean; signedBy: string | null }> {
  const catalog = await fetchMarketplaceCatalog(options);
  const item = catalog.find((entry) => entry.slug === slug && entry.kind === kind);
  if (!item) {
    throw new MarketplaceError('PACKAGE_NOT_FOUND', `${kind} '${slug}' not found in marketplace.`, 404);
  }
  // Paid items need a licence, which Mayo cannot check yet: never install them for free.
  if ((item.price ?? 'free').trim().toLowerCase() !== 'free') {
    throw new MarketplaceError('PAID_ITEM', `${item.name} is a paid ${kind}. Buying from the marketplace is not available yet.`, 402);
  }

  const registryUrl = options.registryUrl ?? getEnvConfig().MARKETPLACE_URL;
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
    // The name must also resolve to public addresses only (no internal hosts behind a public name).
    try {
      await assertResolvesToPublicHost(dlHost);
    } catch {
      throw new MarketplaceError('UNSAFE_DOWNLOAD_URL', 'Marketplace package downloadUrl must point to a public host.', 400);
    }
  }

  const fetchImpl = options.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(item.downloadUrl, {
      headers: { 'User-Agent': 'Mayo-Marketplace/1.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new MarketplaceError('DOWNLOAD_FAILED', 'Failed to download package (network error or redirect).', 502);
  }
  if (!res.ok) {
    throw new MarketplaceError('DOWNLOAD_FAILED', `Failed to download package (HTTP ${res.status}).`, 502);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_PACKAGE_BYTES) {
    throw new MarketplaceError('PACKAGE_TOO_LARGE', 'Downloaded package exceeds 25 MB limit.', 400);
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

  const theme = await installThemeFromZip(db, buf, baseDir);
  return {
    slug: theme.slug,
    kind: 'theme',
    version: theme.version,
    requiresConsent: false,
    signedBy,
  };
}
