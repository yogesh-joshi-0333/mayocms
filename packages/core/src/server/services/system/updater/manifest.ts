/**
 * @module services/system/updater/manifest.ts
 * @description The signed release manifest that says which Mayo version may be installed. Nothing is installed unless
 * its manifest carries a valid Ed25519 signature from a trusted publisher key, the version is newer than the running
 * one (so an old signed manifest cannot be replayed to downgrade a site) and this Node.js is new enough.
 */

import type { KeyObject } from 'node:crypto';
import { z } from 'zod';
import { verifyPackageSignature } from '../../marketplace/package-signing.js';

export type UpdateErrorCode =
  | 'UNREACHABLE'
  | 'BAD_MANIFEST'
  | 'BAD_REQUEST'
  | 'BAD_SIGNATURE'
  | 'NOT_NEWER'
  | 'NODE_TOO_OLD'
  | 'NOT_A_PACKAGE_INSTALL'
  | 'BUSY'
  | 'BACKUP_FAILED'
  | 'INSTALL_FAILED'
  | 'INTEGRITY_MISMATCH'
  | 'ROLLED_BACK'
  | 'ROLLBACK_FAILED'
  | 'NO_SNAPSHOT'
  | 'BACKUP_MISSING';

/** An expected failure with a stable code; the message is safe to show to an admin. */
export class UpdateError extends Error {
  constructor(
    public readonly code: UpdateErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'UpdateError';
  }
}

const SEMVER = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
const MAX_MANIFEST_BYTES = 64 * 1024;

const ManifestSchema = z
  .object({
    version: z.string().regex(SEMVER),
    publishedAt: z
      .string()
      .max(40)
      .refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)), 'must be an ISO timestamp'),
    notes: z.string().max(20_000),
    minNode: z.string().regex(SEMVER),
    /** npm's SRI string for the published tarball. */
    integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/),
    migrations: z.boolean(),
    keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/, 'must be a base64 Ed25519 signature'),
  })
  .strict();

export type ReleaseManifest = z.infer<typeof ManifestSchema>;

/** The exact bytes that are signed: the manifest without its signature, keys in a fixed order. */
export function canonicalManifest(body: Omit<ReleaseManifest, 'signature'>): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: body.version,
      publishedAt: body.publishedAt,
      notes: body.notes,
      minNode: body.minNode,
      integrity: body.integrity,
      migrations: body.migrations,
      keyId: body.keyId,
    }),
    'utf8',
  );
}

/** Strict semver precedence for plain `x.y.z` versions. Returns 1, 0 or -1. Damaged versions throw. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): string[] => {
    if (typeof v !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v)) throw new UpdateError('BAD_MANIFEST', 'A version in the release information is not valid.');
    return v.split('.');
  };
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const x = pa[i]!;
    const y = pb[i]!;
    // Compare as decimal strings: Number() would round parts past 2^53 and call a newer release equal.
    if (x.length !== y.length) return x.length > y.length ? 1 : -1;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function parseReleaseManifest(raw: unknown): ReleaseManifest {
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) throw new UpdateError('BAD_MANIFEST', 'The release information is not valid.');
  return parsed.data;
}

export interface InstallCheckContext {
  /** The running Mayo version. */
  current: string;
  nodeVersion: string;
  keys: Map<string, KeyObject>;
}

/** Throws unless this manifest may be installed now. Returns it unchanged so calls can be chained. */
export function checkManifestForInstall(manifest: ReleaseManifest, ctx: InstallCheckContext): ReleaseManifest {
  // Re-validate: a caller that skipped parseReleaseManifest must not bypass the field rules.
  manifest = parseReleaseManifest(manifest);
  const key = ctx?.keys instanceof Map ? ctx.keys.get(manifest.keyId) : undefined;
  const { signature, ...body } = manifest;
  if (!key || !verifyPackageSignature(canonicalManifest(body), signature, key)) {
    throw new UpdateError('BAD_SIGNATURE', 'The release is not signed by a trusted publisher, so it was not installed.');
  }
  if (compareVersions(manifest.version, ctx.current) <= 0) {
    throw new UpdateError('NOT_NEWER', `Version ${manifest.version} is not newer than the installed ${ctx.current}.`);
  }
  if (compareVersions(ctx.nodeVersion.replace(/^v/, ''), manifest.minNode) < 0) {
    throw new UpdateError('NODE_TOO_OLD', `This release needs Node.js ${manifest.minNode} or newer; this server runs ${ctx.nodeVersion}.`);
  }
  return manifest;
}

export interface FetchManifestOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Tests and local development may use http://localhost; production never does. */
  allowLocalHttp?: boolean;
}

/** Downloads and parses the manifest: HTTPS only, no redirects, a size limit and a timeout. */
export async function fetchReleaseManifest(url: string, options: FetchManifestOptions = {}): Promise<ReleaseManifest> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new UpdateError('UNREACHABLE', 'The update address is not valid.');
  }
  if (parsedUrl.username || parsedUrl.password) throw new UpdateError('UNREACHABLE', 'The update address is not valid.');
  const localHttp = options.allowLocalHttp === true && parsedUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsedUrl.hostname);
  if (parsedUrl.protocol !== 'https:' && !localHttp) {
    throw new UpdateError('UNREACHABLE', 'Updates are only fetched over HTTPS.');
  }
  let text: string;
  let tooLarge = false;
  try {
    const res = await (options.fetchFn ?? fetch)(parsedUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(Number.isFinite(options.timeoutMs) ? Math.min(60_000, Math.max(100, Math.floor(options.timeoutMs!))) : 8000),
      headers: { Accept: 'application/json', 'User-Agent': 'Mayo-Updater/1.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_MANIFEST_BYTES) tooLarge = true;
    // Read only as much as the limit allows: a server that never stops cannot fill the memory.
    const reader = tooLarge ? null : res.body?.getReader();
    if (tooLarge) text = '';
    else if (!reader) text = await res.text();
    else {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        size += part.value.byteLength;
        if (size > MAX_MANIFEST_BYTES) {
          await reader.cancel().catch(() => undefined);
          tooLarge = true;
          break;
        }
        chunks.push(part.value);
      }
      text = Buffer.concat(chunks).toString('utf8');
    }
  } catch {
    throw new UpdateError('UNREACHABLE', 'The update server could not be reached. Try again later.');
  }
  if (tooLarge || Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) throw new UpdateError('BAD_MANIFEST', 'The release information is too large.');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new UpdateError('BAD_MANIFEST', 'The release information is not valid.');
  }
  return parseReleaseManifest(json);
}
