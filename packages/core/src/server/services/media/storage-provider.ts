/**
 * @module services/media/storage-provider.ts
 * @description Pluggable media storage abstraction supporting local disk
 * S3-compatible object storage (AWS S3, Cloudflare R2, MinIO) via AWS SigV4, and Vercel Blob.
 */

import { createHash, createHmac } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { getEnvConfig } from '../../config/env.js';
import { storageContentDisposition } from './upload-headers.js';

export interface StorageProvider {
  putObject(key: string, body: Buffer, contentType: string): Promise<string>;
  getObject?(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  getPublicUrl(key: string): string;
  /**
   * A short-lived signed link to read one object from a private bucket
   * (task 74). Only storages that can sign links offer it; callers must
   * check for the method and never fall back to a public link for a
   * private file.
   */
  presignGet?(key: string, options?: PresignGetOptions): Promise<string>;
  /**
   * A short-lived signed address the browser uploads one object to
   * directly (task 75), bound to one content type. The object is not a
   * media asset until the server has checked its real bytes.
   */
  presignPut?(key: string, options: PresignPutOptions): Promise<PresignedUpload>;
  /** Size/type/etag of a stored object, or null when it is not there. */
  headObject?(key: string): Promise<StorageObjectHead | null>;
  /**
   * Bytes `start`..`end` (both included, at most 16 MiB) of a stored
   * object, so a direct upload's real type can be sniffed from its first
   * bytes before the whole file is fetched or made public (task 75).
   */
  getObjectRange?(key: string, start: number, end: number): Promise<Buffer>;
}

/** A byte range a storage can answer from memory without risking the box. */
function assertObjectRange(start: number, end: number): void {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end - start + 1 > 16 * 1024 * 1024) {
    throw new Error('Object range must be whole byte positions, start at or after 0, end at or after start, and at most 16 MiB.');
  }
}

export interface PresignGetOptions {
  /** Link lifetime in seconds (default 3600, at most 7 days: the SigV4 limit). */
  expiresInSeconds?: number;
  /** Sent back as the response Cache-Control, signed into the link (e.g. `private, no-store`). */
  responseCacheControl?: string;
  /** Sent back as the response Content-Disposition, signed into the link. Default: the safe
   * disposition for the file type (PDF inline, SVG attachment); pass null for none. */
  responseContentDisposition?: string | null;
  /** Sent back as the response Content-Type, signed into the link, so a mislabelled object
   * cannot be sniffed into a page. */
  responseContentType?: string;
  /** Clock override for tests. */
  now?: Date;
}

export interface PresignPutOptions {
  /** The one content type the upload is signed for; any other type is refused by the storage. */
  contentType: string;
  /** Link lifetime in seconds (default 900, at most 7 days: the SigV4 limit). */
  expiresInSeconds?: number;
  /** Clock override for tests. */
  now?: Date;
}

export interface PresignedUpload {
  url: string;
  method: 'PUT';
  /** Headers the browser must send exactly as given, or the storage refuses the upload. */
  headers: Record<string, string>;
  expiresAt: string;
}

export interface StorageObjectHead {
  size: number;
  contentType: string | null;
  etag: string | null;
}

/**
 * A storage key is a plain relative path of named segments. `.`/`..`/empty
 * segments, backslashes and control characters are refused on every storage,
 * so a key can never climb out of the uploads folder, the S3 prefix or the
 * Blob store, and the written object and its public address always agree.
 */
function cleanStorageKey(key: string): string {
  const segments = key.replace(/^\/+/, '').split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || /[\\\u0000-\u001f\u007f]/.test(seg))) {
    throw new Error(`Invalid storage key '${key}': escapes uploads root.`);
  }
  return segments.join('/');
}

/**
 * The key as URL path segments (`#`, `?`, spaces etc. cannot cut the address
 * short). A segment that already carries a `%XX` escape (an imported or older
 * key) is decoded first, so it is encoded once, not twice; a decoded `.`/`..`
 * stays encoded so it cannot climb in the address either.
 */
function encodeStorageKey(key: string): string {
  return cleanStorageKey(key).split('/').map((seg) => {
    let decoded = seg;
    try { decoded = decodeURIComponent(seg); } catch { /* a bare % stays literal */ }
    if (decoded === '.' || decoded === '..') return decoded.replace(/\./g, '%2E');
    return encodeURIComponent(decoded);
  }).join('/');
}

/** One key segment with a single %XX decode (imported/older keys), as above. */
function decodeKeySegment(seg: string): string {
  try { return decodeURIComponent(seg); } catch { return seg; }
}

/**
 * The key as S3 path segments: decoded once like `encodeStorageKey`, then
 * SigV4-encoded. Header-signed requests, presigned links and public links
 * must all spell the object the same way, or a presigned link to an
 * imported `%20` key (or one with `!'()*`) names a different object than
 * the upload wrote.
 */
function encodeS3Key(key: string): string {
  return cleanStorageKey(key).split('/').map((seg) => {
    const decoded = decodeKeySegment(seg);
    if (decoded === '.' || decoded === '..') return decoded.replace(/\./g, '%2E');
    return awsEncode(decoded);
  }).join('/');
}

/** The configured prefix as S3 path segments (literal: a `%` in it stays a `%`). */
function encodeS3Prefix(prefix?: string): string {
  const normalized = normalizePrefix(prefix);
  return normalized ? `${normalized.slice(0, -1).split('/').map(awsEncode).join('/')}/` : '';
}

/** A base address with any query/fragment dropped, so appending a key stays in the path. */
function cleanBaseUrl(base: string): string {
  try {
    const url = new URL(base);
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return base.split(/[?#]/)[0]!.replace(/\/+$/, '');
  }
}

export class LocalStorageProvider implements StorageProvider {
  private readonly rootDir: string;

  constructor(uploadsDir: string) {
    this.rootDir = resolve(uploadsDir);
  }

  private resolveKeyPath(key: string): string {
    const fullPath = resolve(this.rootDir, cleanStorageKey(key));
    if (!fullPath.startsWith(this.rootDir + sep)) {
      throw new Error(`Invalid storage key '${key}': escapes uploads root.`);
    }
    return fullPath;
  }

  /**
   * The lexical check above is not enough on local disk: a symlink (or a
   * Windows junction) planted inside uploads would carry a clean key to a
   * file outside it. Every existing component of the key — folders and the
   * file itself — must really live under the uploads root. The root itself
   * may be a symlink (a common way to put uploads on another disk); its real
   * place is the boundary. Missing components end the walk: they cannot be
   * links, and a put creates them as plain folders afterwards.
   */
  private async assertRealPathInside(key: string): Promise<string> {
    const dest = this.resolveKeyPath(key);
    let realRoot: string;
    try {
      realRoot = await realpath(this.rootDir);
    } catch {
      return dest; // No uploads folder yet: nothing exists to escape through.
    }
    const inside = (p: string): boolean => {
      const norm = (v: string) => (process.platform === 'win32' ? v.toLowerCase() : v);
      return norm(p) === norm(realRoot) || norm(p).startsWith(norm(realRoot) + sep);
    };
    let cur = this.rootDir;
    for (const segment of cleanStorageKey(key).split('/')) {
      cur = resolve(cur, segment);
      let stat;
      try {
        stat = await lstat(cur);
      } catch {
        break;
      }
      // A broken link cannot be shown to stay inside, so it is refused too:
      // writing through it would create its outside target.
      if (stat.isSymbolicLink() && !inside(await realpath(cur).catch(() => ''))) {
        throw new Error(`Invalid storage key '${key}': escapes uploads root.`);
      }
    }
    return dest;
  }

  async putObject(key: string, body: Buffer, _contentType: string): Promise<string> {
    // Check before mkdir: creating folders through a planted link would
    // already write outside uploads. Check again after, for the folders
    // just made and the file about to be overwritten.
    const dest = await this.assertRealPathInside(key);
    await mkdir(dirname(dest), { recursive: true });
    await this.assertRealPathInside(key);
    await writeFile(dest, body);
    return this.getPublicUrl(key);
  }

  async getObject(key: string): Promise<Buffer> {
    try {
      return await readFile(await this.assertRealPathInside(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Storage object '${key}' not found.`);
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await rm(await this.assertRealPathInside(key), { force: true });
  }

  async headObject(key: string): Promise<StorageObjectHead | null> {
    try {
      const info = await stat(await this.assertRealPathInside(key));
      return info.isFile() ? { size: info.size, contentType: null, etag: null } : null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
    assertObjectRange(start, end);
    let handle;
    try {
      handle = await open(await this.assertRealPathInside(key), 'r');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Storage object '${key}' not found.`);
      throw err;
    }
    try {
      const buffer = Buffer.alloc(end - start + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  getPublicUrl(key: string): string {
    return `/uploads/${encodeStorageKey(key)}`;
  }
}

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl?: string;
  /** Folder inside the bucket, e.g. `site-a/`. */
  keyPrefix?: string;
}

function normalizePrefix(prefix?: string): string {
  // Resolve `.`/`..` here: left in a public address they climb out of the
  // bucket when a browser or CDN normalises the URL, while the signed
  // upload address keeps them — the file would be written to one place
  // and read from another.
  const parts: string[] = [];
  for (const part of (prefix ?? '').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.length ? `${parts.join('/')}/` : '';
}

const RETRY_DELAYS_MS = [200, 600];

/** Send a request again after a network error or a 5xx/429 answer (twice, short pauses). */
async function fetchWithRetry(fetchFn: typeof fetch, url: string, init: RequestInit, sign: () => RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let delay = RETRY_DELAYS_MS[attempt] ?? 0;
    try {
      const res = await fetchFn(url, { ...init, ...sign() });
      if ((res.status < 500 && res.status !== 429) || attempt >= RETRY_DELAYS_MS.length) return res;
      // Honour the storage's own back-off (capped, so a stray header
      // cannot park an upload for minutes), and free the connection:
      // an unread error body holds its socket until it times out.
      const retryAfter = Number(res.headers.get('retry-after'));
      if (Number.isFinite(retryAfter) && retryAfter > 0) delay = Math.min(retryAfter * 1000, 5000);
      await res.body?.cancel().catch(() => undefined);
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
    }
    await new Promise((r) => setTimeout(r, delay));
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

export class S3StorageProvider implements StorageProvider {
  private readonly config: S3StorageConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: S3StorageConfig, fetchFn: typeof fetch = fetch) {
    if (!config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey) {
      throw new Error('S3 storage requires S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY.');
    }
    // A bucket spelled with slashes or spaces would climb out of the
    // bucket/prefix in every address built from it; a query, fragment or
    // password in the endpoint would do the same to the object path.
    // Refuse plainly instead of signing addresses to somewhere else.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(config.bucket) || config.bucket.includes('..')) {
      throw new Error('S3_BUCKET must be one bucket name, like mayo-media, without slashes or spaces.');
    }
    if (!config.region || /[\s\u0000-\u001f\u007f/]/.test(config.region)) {
      throw new Error('S3_REGION must be one region name, like eu-central-1 or auto.');
    }
    for (const [name, value] of [['S3_ENDPOINT', config.endpoint], ['S3_PUBLIC_URL', config.publicUrl]] as const) {
      if (!value) continue;
      let parsed: URL;
      try { parsed = new URL(value); } catch { throw new Error(`${name} must be a full address, like https://s3.example.com.`); }
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error(`${name} must be an http(s) address without a password, query or fragment.`);
      }
    }
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private buildObjectUrl(key: string): URL {
    const base = this.config.endpoint.replace(/\/+$/, '');
    return new URL(`${base}/${awsEncode(this.config.bucket)}/${encodeS3Prefix(this.config.keyPrefix)}${encodeS3Key(key)}`);
  }

  private signHeaders(
    method: 'GET' | 'PUT' | 'DELETE' | 'HEAD',
    url: URL,
    payloadHash: string,
    extraHeaders: Record<string, string> = {}
  ): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const service = 's3';

    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...extraHeaders,
    };

    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k] ?? ''}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method,
      url.pathname,
      url.search ? url.search.slice(1) : '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.config.region}/${service}/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmacSha256(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.config.region);
    const kService = hmacSha256(kRegion, service);
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = hmacSha256(kSigning, stringToSign).toString('hex');

    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<string> {
    const url = this.buildObjectUrl(key);
    const payloadHash = sha256Hex(body);
    const disposition = storageContentDisposition(key);
    const res = await fetchWithRetry(this.fetchFn, url.toString(), { method: 'PUT', body: new Uint8Array(body) }, () => ({
      headers: this.signHeaders('PUT', url, payloadHash, {
        'content-type': contentType,
        ...(disposition ? { 'content-disposition': disposition } : {}),
      }),
    }));
    if (!res.ok) {
      throw new Error(`S3 PUT failed (${res.status}): ${await res.text()}`);
    }
    return this.getPublicUrl(key);
  }

  async getObject(key: string): Promise<Buffer> {
    const url = this.buildObjectUrl(key);
    const res = await fetchWithRetry(this.fetchFn, url.toString(), { method: 'GET' }, () => ({
      headers: this.signHeaders('GET', url, sha256Hex('')),
    }));
    if (res.status === 404) throw new Error(`Storage object '${key}' not found.`);
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status}): ${await res.text()}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async deleteObject(key: string): Promise<void> {
    const url = this.buildObjectUrl(key);
    const res = await fetchWithRetry(this.fetchFn, url.toString(), { method: 'DELETE' }, () => ({
      headers: this.signHeaders('DELETE', url, sha256Hex('')),
    }));
    if (!res.ok && res.status !== 404) {
      throw new Error(`S3 DELETE failed (${res.status}): ${await res.text()}`);
    }
  }

  getPublicUrl(key: string): string {
    return s3PublicUrl(this.config, key);
  }

  /**
   * SigV4 query-string authentication: the signature covers the method, the
   * encoded path, every query value and the signed headers, so changing the
   * expiry, the cache header or the content type breaks the link. The
   * payload is UNSIGNED-PAYLOAD (the bytes are not known when signing);
   * a PUT is therefore bound by its signed content-type header only, never
   * by size, which the server must check after the upload (task 75).
   */
  private presign(
    method: 'GET' | 'PUT',
    key: string,
    options: { expiresInSeconds: number; signedHeaders: Record<string, string>; query?: Record<string, string>; now?: Date }
  ): string {
    const expires = options.expiresInSeconds;
    if (!Number.isInteger(expires) || expires < 1 || expires > 7 * 24 * 3600) {
      throw new Error('Presigned link expiry must be a whole number of seconds between 1 and 604800 (7 days).');
    }
    const endpoint = new URL(this.config.endpoint.replace(/\/+$/, ''));
    const canonicalPath =
      endpoint.pathname.replace(/\/+$/, '') +
      '/' +
      awsEncode(this.config.bucket) +
      '/' +
      encodeS3Prefix(this.config.keyPrefix) +
      encodeS3Key(key);
    const now = options.now ?? new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${this.config.region}/s3/aws4_request`;
    const headers: Record<string, string> = { host: endpoint.host, ...options.signedHeaders };
    const signedHeaderNames = Object.keys(headers).sort();
    const query: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.config.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expires),
      'X-Amz-SignedHeaders': signedHeaderNames.join(';'),
      ...options.query,
    };
    const canonicalQuery = Object.keys(query)
      .sort()
      .map((name) => `${awsEncode(name)}=${awsEncode(query[name]!)}`)
      .join('&');
    const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]!.trim()}\n`).join('');
    const canonicalRequest = [
      method,
      canonicalPath,
      canonicalQuery,
      canonicalHeaders,
      signedHeaderNames.join(';'),
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const kDate = hmacSha256(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.config.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = hmacSha256(kSigning, stringToSign).toString('hex');
    return `${endpoint.origin}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  async presignGet(key: string, options: PresignGetOptions = {}): Promise<string> {
    const disposition =
      options.responseContentDisposition === undefined ? storageContentDisposition(key) : options.responseContentDisposition;
    const query: Record<string, string> = {};
    if (options.responseCacheControl) query['response-cache-control'] = options.responseCacheControl;
    if (disposition) query['response-content-disposition'] = disposition;
    if (options.responseContentType) query['response-content-type'] = options.responseContentType;
    return this.presign('GET', key, {
      expiresInSeconds: options.expiresInSeconds ?? 3600,
      signedHeaders: {},
      query: Object.keys(query).length > 0 ? query : undefined,
      now: options.now,
    });
  }

  async presignPut(key: string, options: PresignPutOptions): Promise<PresignedUpload> {
    // The type is signed into a header the browser must send back exactly;
    // anything that cannot travel in one header is refused, not signed.
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+(;[^\u0000-\u001f\u007f]*)?$/.test(options.contentType)) {
      throw new Error('Presigned upload content type must be one media type, like image/webp.');
    }
    const expiresInSeconds = options.expiresInSeconds ?? 900;
    const now = options.now ?? new Date();
    const url = this.presign('PUT', key, {
      expiresInSeconds,
      signedHeaders: { 'content-type': options.contentType },
      now,
    });
    return {
      url,
      method: 'PUT',
      headers: { 'Content-Type': options.contentType },
      expiresAt: new Date(now.getTime() + expiresInSeconds * 1000).toISOString(),
    };
  }

  async headObject(key: string): Promise<StorageObjectHead | null> {
    const url = this.buildObjectUrl(key);
    const res = await fetchWithRetry(this.fetchFn, url.toString(), { method: 'HEAD' }, () => ({
      headers: this.signHeaders('HEAD', url, sha256Hex('')),
    }));
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 HEAD failed (${res.status}).`);
    }
    const size = Number(res.headers.get('content-length'));
    return {
      size: Number.isFinite(size) ? size : 0,
      contentType: res.headers.get('content-type'),
      etag: res.headers.get('etag')?.replace(/^"|"$/g, '') ?? null,
    };
  }

  async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
    assertObjectRange(start, end);
    const url = this.buildObjectUrl(key);
    const res = await fetchWithRetry(this.fetchFn, url.toString(), { method: 'GET' }, () => ({
      headers: this.signHeaders('GET', url, sha256Hex(''), { range: `bytes=${start}-${end}` }),
    }));
    if (res.status === 404) throw new Error(`Storage object '${key}' not found.`);
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status}): ${await res.text()}`);
    }
    // A storage that ignores Range answers 200 with the whole object;
    // only the asked-for bytes are handed back either way.
    return Buffer.from(await res.arrayBuffer()).subarray(0, end - start + 1);
  }
}

/** SigV4 URI encoding: everything except the unreserved `A-Za-z0-9-_.~` is percent-encoded. */
function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

type BlobClient = Pick<typeof import('@vercel/blob'), 'put' | 'del'>;

/**
 * A public Vercel Blob store. Its package finds the credentials itself: the short-lived identity Vercel gives
 * a function of a connected project, or BLOB_READ_WRITE_TOKEN.
 */
export class VercelBlobStorageProvider implements StorageProvider {
  constructor(
    private readonly storeId: string,
    private readonly loadClient: () => Promise<BlobClient> = () => import('@vercel/blob'),
    private readonly fetchFn: typeof fetch = fetch
  ) {
    if (!storeId) throw new Error('Vercel Blob storage requires BLOB_STORE_ID (connect a Blob store to the project).');
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<string> {
    const cleanKey = cleanStorageKey(key);
    const { put } = await this.loadClient();
    // Same key, same address, as on the other storages.
    await put(cleanKey, body, { access: 'public', contentType, addRandomSuffix: false, allowOverwrite: true });
    return this.getPublicUrl(key);
  }

  async getObject(key: string): Promise<Buffer> {
    const res = await this.fetchFn(this.getPublicUrl(key));
    if (res.status === 404) throw new Error(`Storage object '${key}' not found.`);
    if (!res.ok) throw new Error(`Vercel Blob GET failed (${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  }

  async deleteObject(key: string): Promise<void> {
    const { del } = await this.loadClient();
    await del(this.getPublicUrl(key));
  }

  async headObject(key: string): Promise<StorageObjectHead | null> {
    const res = await this.fetchFn(this.getPublicUrl(key), { method: 'HEAD' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Vercel Blob HEAD failed (${res.status}).`);
    const size = Number(res.headers.get('content-length'));
    return {
      size: Number.isFinite(size) ? size : 0,
      contentType: res.headers.get('content-type'),
      etag: res.headers.get('etag')?.replace(/^"|"$/g, '') ?? null,
    };
  }

  async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
    assertObjectRange(start, end);
    const res = await this.fetchFn(this.getPublicUrl(key), { headers: { range: `bytes=${start}-${end}` } });
    if (res.status === 404) throw new Error(`Storage object '${key}' not found.`);
    if (!res.ok) throw new Error(`Vercel Blob GET failed (${res.status}).`);
    return Buffer.from(await res.arrayBuffer()).subarray(0, end - start + 1);
  }

  getPublicUrl(key: string): string {
    return blobPublicUrl(this.storeId, key);
  }
}

function blobPublicUrl(storeId: string, key: string): string {
  // Only store-name characters may reach the host: a mistyped ID with
  // dots or slashes must not move media addresses to another host.
  const host = storeId.replace(/^store_/, '').toLowerCase().replace(/[^a-z0-9-]/g, '');
  return `https://${host}.public.blob.vercel-storage.com/${encodeStorageKey(key)}`;
}

function s3PublicUrl(config: Pick<S3StorageConfig, 'endpoint' | 'bucket' | 'publicUrl' | 'keyPrefix'>, key: string): string {
  const cleanKey = encodeS3Prefix(config.keyPrefix) + encodeS3Key(key);
  if (config.publicUrl) {
    return `${cleanBaseUrl(config.publicUrl)}/${cleanKey}`;
  }
  return new URL(`${cleanBaseUrl(config.endpoint)}/${awsEncode(config.bucket)}/${cleanKey}`).toString();
}

/**
 * Public URL of a stored media file (its storage key, e.g. `2026/12/<id>.webp`) for the configured storage:
 * `/uploads/<key>` on local disk, the bucket or `S3_PUBLIC_URL` address with `STORAGE_PROVIDER=s3`, the store's
 * address with `STORAGE_PROVIDER=vercel-blob`.
 * Needs no credentials, so listing media never fails on an S3 setting that only uploads use.
 */
export function mediaPublicUrl(rawKey: string): string {
  const key = rawKey.replace(/^\/+/, '').split('/').map((seg) => {
    if (seg === '.' || seg === '..') return seg.replace(/\./g, '%2E');
    try { return encodeURIComponent(decodeURIComponent(seg)); } catch { return encodeURIComponent(seg); }
  }).join('/');
  const env = getEnvConfig();
  if (env.MEDIA_BASE_URL) return `${cleanBaseUrl(env.MEDIA_BASE_URL)}/${key.replace(/^\/+/, '')}`;
  // The storage address builders encode the raw key themselves; passing the
  // already-encoded key would double-encode spaces and the like.
  if (env.STORAGE_PROVIDER === 'vercel-blob' && env.BLOB_STORE_ID) {
    try { return blobPublicUrl(env.BLOB_STORE_ID, rawKey); } catch { /* fall through to the local address */ }
  }
  if (env.STORAGE_PROVIDER === 's3' && (env.S3_PUBLIC_URL || (env.S3_ENDPOINT && env.S3_BUCKET))) {
    try {
      return s3PublicUrl({ endpoint: env.S3_ENDPOINT, bucket: env.S3_BUCKET, publicUrl: env.S3_PUBLIC_URL || undefined, keyPrefix: env.S3_KEY_PREFIX }, rawKey);
    } catch {
      // A malformed S3_ENDPOINT: fall back to the local address rather than break every page.
    }
  }
  return `/uploads/${key.replace(/^\/+/, '')}`;
}

/** CSP `media-src`: this site, plus the one address uploads are served from when that is another host. */
export function mediaCspSource(): string {
  const url = mediaPublicUrl('x');
  return URL.canParse(url) ? `'self' ${new URL(url).origin}` : "'self'"; // a relative or mistyped address
}

export type StorageKind = 'local' | 's3' | 'vercel-blob';

/**
 * One named storage from the environment settings, whatever
 * `STORAGE_PROVIDER` currently selects — `media:migrate` (task 74) copies
 * to a storage the site is not using yet. Throws plainly when that
 * storage's settings are incomplete.
 */
export function getStorageProviderFor(kind: StorageKind, uploadsDir: string): StorageProvider {
  const env = getEnvConfig();
  if (kind === 'vercel-blob') return new VercelBlobStorageProvider(env.BLOB_STORE_ID);
  if (kind === 's3') {
    return new S3StorageProvider({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      publicUrl: env.S3_PUBLIC_URL || undefined,
      keyPrefix: env.S3_KEY_PREFIX,
    });
  }
  return new LocalStorageProvider(uploadsDir);
}

export function getStorageProvider(uploadsDir: string): StorageProvider {
  return getStorageProviderFor(getEnvConfig().STORAGE_PROVIDER, uploadsDir);
}
