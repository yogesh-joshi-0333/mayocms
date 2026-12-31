/**
 * @module services/plugins/plugin-http.ts
 * @description Host-side HTTP fetch helper for plugins with per-host allowlist,
 * post-DNS SSRF blocking (private/loopback/link-local IPs), and cross-host redirect rejection.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  const c = parts[2];
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 (protocol), 192.0.2.0/24 (documentation)
  if (a === 192 && b === 31 && c === 196) return true; // 192.31.196.0/24 (AS112)
  if (a === 192 && b === 52 && c === 193) return true; // 192.52.193.0/24 (AMT)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 175 && c === 48) return true; // 192.175.48.0/24 (AS112)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (documentation)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (documentation)
  if (a >= 224) return true; // 224.0.0.0/4 (multicast), 240.0.0.0/4 (reserved), 255.255.255.255 (broadcast)
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    return isPrivateIpv4(ip);
  }

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const rest = ip.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      return isPrivateIpv4(rest);
    }
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpv4(ipv4);
      }
    }
  }

  if (net.isIPv6(ip)) {
    // Strip zone index if present (e.g. fe80::1%eth0)
    const clean = ip.split('%')[0];
    if (clean === '::1' || clean === '0:0:0:0:0:0:0:1' || clean === '::' || clean === '0:0:0:0:0:0:0:0') {
      return true;
    }
    const firstHextet = clean.split(':')[0] ?? '';
    const firstVal = parseInt(firstHextet || '0', 16);
    // Only global unicast (2000::/3) is public. Everything else (::/8 incl. IPv4-compatible
    // ::127.0.0.1, 64:ff9b::/96 NAT64, ULA, link-local, multicast) can reach internal hosts.
    if (Number.isNaN(firstVal) || clean.startsWith('::') || firstVal < 0x2000 || firstVal > 0x3fff) return true;
    // 6to4 (2002::/16) and Teredo (2001:0::/32) embed IPv4 addresses: not allowed either.
    const secondHextet = parseInt(clean.split(':')[1] || '0', 16);
    if (firstVal === 0x2002 || (firstVal === 0x2001 && secondHextet === 0)) return true;
    if (!Number.isNaN(firstVal)) {
      // fc00::/7 (Unique local IPv6: 0xfc00 - 0xfdff)
      if ((firstVal & 0xfe00) === 0xfc00) return true;
      // fe80::/10 (Link-local IPv6: 0xfe80 - 0xfebf)
      if ((firstVal & 0xffc0) === 0xfe80) return true;
      // ff00::/8 (Multicast IPv6: 0xff00 - 0xffff)
      if ((firstVal & 0xff00) === 0xff00) return true;
      // 2001:db8::/32 (Documentation)
      if (firstVal === 0x2001 && secondHextet === 0x0db8) return true;
    }
    return false;
  }

  // Not an IP literal: a host name. Callers resolve it and check every address.
  return false;
}

/**
 * Resolves a host name and throws if any of its addresses is private or reserved (or it does not
 * resolve). For server-side downloads of URLs that come from outside (marketplace packages).
 */
export async function assertResolvesToPublicHost(host: string): Promise<void> {
  const clean = host.replace(/^\[|\]$/g, '');
  if (net.isIP(clean)) {
    if (isPrivateOrReservedIp(clean)) throw new Error(`Host ${host} is a private or reserved address.`);
    return;
  }
  const addresses = await dnsLookup(clean, { all: true });
  if (addresses.length === 0 || addresses.some((a) => !net.isIP(a.address.split('%')[0]!) || isPrivateOrReservedIp(a.address))) {
    throw new Error(`Host ${host} resolves to a private or reserved address.`);
  }
}

export interface SafePluginFetchOptions {
  lookup?: (hostname: string) => Promise<Array<{ address: string; family?: number }>>;
  fetchFn?: typeof fetch;
  requestFn?: typeof https.request;
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * Looks up the plugin's own secret `name` for a `{{secret:name}}` reference; null when unset.
   * `host` is the exact host the request goes to, so a secret tied to declared hosts
   * (plugin.json `secrets[].hosts`, Audit 213) can be refused for any other host.
   */
  resolveSecret?: (name: string, host: string) => Promise<string | null>;
}

const SECRET_REF = /\{\{secret:([a-z0-9][a-z0-9_-]{0,63})\}\}/g;

/** Replaces `{{secret:name}}` in header values and the body. The plugin never sees the value. */
export async function resolveSecretRefs(
  req: { headers: Record<string, string>; body?: string },
  resolve: ((name: string, host: string) => Promise<string | null>) | undefined,
  host = ''
): Promise<void> {
  const swap = async (text: string, isHeader: boolean): Promise<string> => {
    const names = [...new Set([...text.matchAll(SECRET_REF)].map((m) => m[1]!))];
    if (names.length === 0) return text;
    if (!resolve) throw new Error('Secret references are not available here.');
    let out = text;
    for (const name of names) {
      const value = await resolve(name, host);
      if (value === null || value === undefined) throw new Error(`Secret "${name}" is not set for this plugin.`);
      if (isHeader && /[\r\n\0]/.test(value)) throw new Error(`Secret "${name}" is not valid in a header.`);
      out = out.split(`{{secret:${name}}}`).join(value);
    }
    return out;
  };
  for (const k of Object.keys(req.headers)) req.headers[k] = await swap(req.headers[k]!, true);
  if (req.body !== undefined) req.body = await swap(req.body, false);
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_DEADLINE_MS = 30_000;
/** A plugin fetch (DNS and every redirect) ends before the plugin's own 30 s host-call limit. */
const PLUGIN_FETCH_DEADLINE_MS = 25_000;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * Resolves a host name and returns ONE address that is checked to be public. Callers must connect to
 * exactly this address (see pinnedRequest): connecting by name would look the name up a second time,
 * and a DNS server controlled by an attacker can answer differently the second time (DNS rebinding).
 */
export async function resolvePublicAddress(
  hostname: string,
  lookupFn: (hostname: string) => Promise<Array<{ address: string; family?: number }>> = (h) => dnsLookup(h, { all: true })
): Promise<PinnedAddress> {
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  const ipFamily = net.isIP(cleanHost);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new Error(`SSRF blocked: private/loopback/link-local IP "${cleanHost}" is not allowed.`);
    }
    return { address: cleanHost, family: ipFamily };
  }
  const records = await lookupFn(cleanHost);
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution failed for "${cleanHost}".`);
  }
  for (const rec of records) {
    // A resolved record must be an IP address; anything else is refused.
    if (!net.isIP(rec.address.split('%')[0]!) || isPrivateOrReservedIp(rec.address)) {
      throw new Error(`SSRF blocked: "${cleanHost}" resolved to private/loopback/link-local IP "${rec.address}".`);
    }
  }
  const first = records[0]!;
  const family: 4 | 6 = first.family === 6 || net.isIP(first.address) === 6 ? 6 : 4;
  return { address: first.address, family };
}

export interface PinnedRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Injection point for tests (https only). */
  requestFn?: typeof https.request;
  /** Longest silence on the socket. */
  timeoutMs?: number;
  /** Longest total time for the whole request, however slowly the server answers. */
  deadlineMs?: number;
  maxBytes?: number;
  /** Past maxBytes, keep the first bytes and resolve instead of failing (webhook receivers may reply at length). */
  truncate?: boolean;
}

/**
 * One request to a pre-checked address. Uses a custom lookup that returns that address (TLS still
 * checks the certificate against the host name, and Host/SNI keep the original name), a fresh
 * connection every time, an idle timeout AND an overall deadline, and a response size cap.
 */
export function pinnedRequest(
  url: URL,
  pinned: PinnedAddress,
  opts: PinnedRequestOptions = {}
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string; raw: Buffer }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadlineMs = opts.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const isHttps = url.protocol === 'https:';
  const requestFn = isHttps ? (opts.requestFn ?? https.request) : (http.request as unknown as typeof https.request);
  const cleanHost = url.hostname.replace(/^\[|\]$/g, '');
  const isIpLiteral = net.isIP(cleanHost) !== 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    // Set after the request exists; the handlers below only run later.
    const active: { deadline?: ReturnType<typeof setTimeout>; req?: ReturnType<typeof https.request> } = {};
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if (active.deadline) clearTimeout(active.deadline);
      active.req?.destroy();
      reject(err);
    };

    const pinnedLookup = (_hostname: string, optsOrCb: unknown, maybeCb?: (...args: unknown[]) => void) => {
      const cb = typeof optsOrCb === 'function' ? (optsOrCb as (...args: unknown[]) => void) : maybeCb;
      const lookupOpts = typeof optsOrCb === 'object' && optsOrCb !== null ? (optsOrCb as { all?: boolean }) : undefined;
      if (!cb) return;
      if (lookupOpts?.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
      else cb(null, pinned.address, pinned.family);
    };

    const headers: Record<string, string> = { ...(opts.headers ?? {}), Host: url.host };
    if (opts.body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(opts.body));

    const req = (active.req = requestFn(
      {
        protocol: url.protocol,
        hostname: cleanHost,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method: opts.method ?? 'GET',
        headers,
        servername: isHttps && !isIpLiteral ? cleanHost : undefined,
        rejectUnauthorized: true,
        // A new connection every time: a pooled socket would skip the pinned lookup.
        agent: false,
        lookup: pinnedLookup as never,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          total += buf.length;
          if (total > maxBytes) {
            if (opts.truncate) {
              if (settled) return;
              settled = true;
              if (active.deadline) clearTimeout(active.deadline);
              chunks.push(buf.subarray(0, Math.max(0, buf.length - (total - maxBytes))));
              const raw = Buffer.concat(chunks);
              resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw.toString('utf8'), raw });
              active.req?.destroy();
              return;
            }
            fail(new Error(`Response exceeded maximum size of ${maxBytes} bytes.`));
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          if (active.deadline) clearTimeout(active.deadline);
          const raw = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw.toString('utf8'), raw });
        });
        res.on('error', fail);
      }
    ));

    active.deadline = setTimeout(() => fail(new Error(`Request exceeded the overall limit of ${deadlineMs}ms.`)), deadlineMs);
    req.on('timeout', () => fail(new Error(`Request timed out after ${timeoutMs}ms.`)));
    req.on('error', fail);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'expect', 'proxy-authorization', 'proxy-connection', 'keep-alive']);
const MAX_REQUEST_BODY = 1024 * 1024;

export interface PluginFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Validates a plugin-supplied fetch init; throws on anything unsafe. */
const MAX_HEADERS = 50;
const MAX_HEADER_BYTES = 16 * 1024;

export function normalizePluginFetchInit(init: unknown): { method: string; headers: Record<string, string>; body?: string } {
  if (init !== undefined && init !== null && (typeof init !== 'object' || Array.isArray(init))) {
    throw new Error('fetch init must be an object such as { method: "POST", headers: {}, body: "..." }.');
  }
  const i = (init ?? {}) as PluginFetchInit;
  const unknownKeys = Object.keys(i).filter((k) => !['method', 'headers', 'body'].includes(k));
  if (unknownKeys.length > 0) throw new Error(`Unknown fetch option "${unknownKeys[0]}" (only method, headers and body are supported).`);
  if (i.method !== undefined && typeof i.method !== 'string') throw new Error('HTTP method must be a string.');
  const method = String(i.method ?? 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) throw new Error(`HTTP method "${method}" is not allowed.`);
  const headers: Record<string, string> = {};
  if (i.headers !== undefined && i.headers !== null) {
    if (typeof i.headers !== 'object' || Array.isArray(i.headers)) throw new Error('headers must be an object.');
    const entries = Object.entries(i.headers);
    if (entries.length > MAX_HEADERS) throw new Error(`At most ${MAX_HEADERS} headers are allowed.`);
    const seen = new Set<string>();
    let headerBytes = 0;
    for (const [k, v] of entries) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(k)) throw new Error(`Invalid header name "${k}".`);
      if (FORBIDDEN_HEADERS.has(k.toLowerCase())) throw new Error(`Header "${k}" is not allowed.`);
      // Header names are case-insensitive: X-A and x-a in one object would
      // otherwise both be sent, with the receiver picking one.
      if (seen.has(k.toLowerCase())) throw new Error(`Header "${k}" was given twice.`);
      seen.add(k.toLowerCase());
      if (typeof v !== 'string' || /[\r\n\0]/.test(v)) throw new Error(`Invalid value for header "${k}".`);
      headerBytes += Buffer.byteLength(k) + Buffer.byteLength(v);
      if (headerBytes > MAX_HEADER_BYTES) throw new Error(`Headers are larger than ${MAX_HEADER_BYTES} bytes in total.`);
      headers[k] = v;
    }
  }
  let body: string | undefined;
  if (i.body !== undefined && i.body !== null) {
    if (typeof i.body !== 'string') throw new Error('body must be a string.');
    if (method === 'GET') throw new Error('A GET request cannot have a body.');
    if (Buffer.byteLength(i.body) > MAX_REQUEST_BODY) throw new Error(`Request body is larger than ${MAX_REQUEST_BODY} bytes.`);
    body = i.body;
  }
  return { method, headers, body };
}

export async function safePluginFetch(
  urlStr: string,
  requirePerm: (perm: string) => void,
  options?: SafePluginFetchOptions,
  init?: unknown
): Promise<{ status: number; body: string }> {
  if (typeof urlStr !== 'string' || urlStr.length > 8192) throw new Error('fetch url must be a string of at most 8192 characters.');
  const initialUrl = new URL(urlStr);
  if (initialUrl.protocol !== 'https:') {
    throw new Error('Only HTTPS requests are allowed.');
  }
  // Credentials in the address would be silently dropped by the pinned
  // request (or leak into logs); use an Authorization header / secret instead.
  if (initialUrl.username || initialUrl.password) {
    throw new Error('URLs with a user name or password are not allowed; use an Authorization header instead.');
  }
  requirePerm(`http:fetch:${initialUrl.host}`);
  const req = normalizePluginFetchInit(init);
  // Redirects may only stay on this host (checked below), so resolving the
  // secret for the first host covers every hop.
  await resolveSecretRefs(req, options?.resolveSecret, initialUrl.host);
  if (req.body !== undefined && Buffer.byteLength(req.body) > MAX_REQUEST_BODY) {
    throw new Error(`Request body is larger than ${MAX_REQUEST_BODY} bytes.`);
  }
  for (const [k, v] of Object.entries(req.headers)) {
    if (Buffer.byteLength(v) > MAX_HEADER_BYTES) throw new Error(`Value for header "${k}" is too large.`);
  }

  const lookupFn = options?.lookup ?? ((host: string) => dnsLookup(host, { all: true }));
  const fetchFn = options?.fetchFn;
  const requestFn = options?.requestFn ?? https.request;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;

  const endsAt = Date.now() + PLUGIN_FETCH_DEADLINE_MS;
  let currentUrl = initialUrl;
  const maxRedirects = 3;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const pinned = await resolvePublicAddress(currentUrl.hostname, lookupFn);

    let status: number;
    let locationHeader: string | undefined;
    let body: string;

    if (fetchFn) {
      const resp = await fetchFn(currentUrl.toString(), { redirect: 'manual', method: req.method, headers: req.headers, body: req.body });
      status = resp.status;
      locationHeader = resp.headers.get('location') ?? undefined;
      body = status >= 300 && status < 400 ? '' : await resp.text();
    } else {
      const resp = await pinnedRequest(currentUrl, pinned, { method: req.method, headers: req.headers, body: req.body, requestFn, timeoutMs, maxBytes, deadlineMs: Math.max(1, endsAt - Date.now()) });
      status = resp.status;
      const rawLoc = resp.headers.location;
      locationHeader = Array.isArray(rawLoc) ? rawLoc[0] : rawLoc;
      body = resp.body;
    }

    // Redirects are followed for GET only: a body or credential headers must never travel to a second URL.
    if (status >= 300 && status < 400 && req.method !== 'GET') return { status, body };
    if (status >= 300 && status < 400) {
      if (!locationHeader) {
        throw new Error('Redirect response missing Location header.');
      }
      const nextUrl = new URL(locationHeader, currentUrl);
      if (nextUrl.username || nextUrl.password) {
        throw new Error('Redirect to a URL with a user name or password is not allowed.');
      }
      if (nextUrl.protocol !== 'https:') {
        throw new Error('Redirect to non-HTTPS URL is not allowed.');
      }
      if (nextUrl.host !== initialUrl.host) {
        throw new Error(`Redirect to a different host ("${nextUrl.host}") is not allowed.`);
      }
      if (hop === maxRedirects) {
        throw new Error('Too many redirects.');
      }
      currentUrl = nextUrl;
      continue;
    }

    return { status, body };
  }

  throw new Error('Too many redirects.');
}
