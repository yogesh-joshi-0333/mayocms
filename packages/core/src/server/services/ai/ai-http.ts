/**
 * @module services/ai/ai-http.ts
 * @description The request to the AI provider. Its address is set by an admin (Settings → AI), so it is treated like a
 * webhook address: only public https addresses by default, no redirects, and the provider's reply body is never
 * printed. A model on your own network (for example a local one) is allowed when the owner sets
 * `MAYO_AI_ALLOW_PRIVATE_URLS=1`.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { isPrivateOrReservedIp, pinnedRequest } from '../plugins/plugin-http.js';
import { ToolError } from './tool-registry.js';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const blocked = (message: string) => new ToolError('AI_PROVIDER_BLOCKED', message, 400);

export interface AiUrlOptions {
  allowPrivate?: boolean;
  /** The addresses a host name resolves to (injected in tests). */
  lookup?: (host: string) => Promise<string[]>;
}

const defaultLookup = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true })).map((r) => r.address);

export function allowPrivateAiUrls(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MAYO_AI_ALLOW_PRIVATE_URLS === '1';
}

/** Throws unless a request to `rawUrl` is acceptable. */
export async function assertAiUrlAllowed(rawUrl: string, options: AiUrlOptions = {}): Promise<URL> {
  return (await resolveAiUrl(rawUrl, options)).url;
}

/** Like assertAiUrlAllowed, but also returns the checked address, so the request can connect to exactly it. */
async function resolveAiUrl(rawUrl: string, options: AiUrlOptions): Promise<{ url: URL; address: string }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw blocked('The AI provider address is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw blocked('The AI provider address must start with https://.');
  // Credentials in the address would be sent to (and logged by) whatever host it names; a fragment is never sent.
  if (url.username || url.password) throw blocked('The AI provider address must not contain a user name or password.');
  if (url.hash) throw blocked('The AI provider address must not contain a #fragment.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const found = net.isIP(host) ? [host] : await (options.lookup ?? defaultLookup)(host).catch(() => [] as string[]);
  // Every answer must be a real IP address: anything else cannot be checked or pinned, so it is refused
  // rather than trusted as public.
  const addresses = Array.isArray(found) ? found : [];
  if (addresses.length === 0 || addresses.some((a) => typeof a !== 'string' || !net.isIP(a.split('%')[0]!))) {
    throw blocked('The AI provider address could not be resolved.');
  }
  const internal = addresses.some((a) => isPrivateOrReservedIp(a));
  if (internal && !options.allowPrivate) {
    throw blocked('The AI provider address points to a private or internal network. If that is intended (a model on your own network), set MAYO_AI_ALLOW_PRIVATE_URLS=1.');
  }
  if (url.protocol === 'http:' && !internal) throw blocked('Use https:// for an AI provider on the internet.');
  return { url, address: addresses[0]! };
}

export function guardedAiFetch(options: AiUrlOptions & { fetchImpl?: FetchLike } = {}): FetchLike {
  const { fetchImpl } = options;
  return async (input, init) => {
    // Only a text body can be sent over the pinned connection; anything else is named, never silently dropped.
    if (init.body !== undefined && init.body !== null && typeof init.body !== 'string') {
      throw new TypeError('The AI provider request body must be text.');
    }
    const { url, address } = await resolveAiUrl(input, { allowPrivate: options.allowPrivate ?? allowPrivateAiUrls(), lookup: options.lookup });
    if (fetchImpl) return fetchImpl(input, { ...init, redirect: 'error' });
    // Connect to the address that was just checked (no second DNS lookup: DNS rebinding). Redirects are not followed.
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const request = pinnedRequest(url, { address, family: net.isIP(address) === 6 ? 6 : 4 }, {
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? init.body : undefined,
      timeoutMs: 600_000,
      deadlineMs: 600_000,
      maxBytes: 10 * 1024 * 1024,
    });
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
    const res = await Promise.race([request, aborted]);
    const noBody = res.status === 204 || res.status === 304 || (res.status >= 100 && res.status < 200);
    if (res.status >= 300 && res.status < 400) throw new TypeError('The AI provider tried to redirect the request.');
    const contentType = res.headers['content-type'];
    return new Response(noBody ? null : res.body, {
      status: res.status,
      headers: typeof contentType === 'string' ? { 'content-type': contentType } : undefined,
    });
  };
}

/** A short, safe reason from a provider's error answer: only a JSON error message, with the key hidden. */
export function providerErrorDetail(body: string, apiKey: string | null | undefined): string {
  if (typeof body !== 'string') return '';
  let message = '';
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown } | null;
    if (!parsed || typeof parsed !== 'object') return '';
    const err = parsed.error;
    if (typeof err === 'string') message = err;
    else if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') message = (err as { message: string }).message;
    else if (typeof parsed.message === 'string') message = parsed.message;
  } catch {
    return '';
  }
  // Strip control and invisible characters first, so a key split by one is still recognised and hidden,
  // and the text cannot smuggle terminal or bidi controls into the admin or a log.
  message = message.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '');
  if (typeof apiKey === 'string' && apiKey) message = message.split(apiKey).join('***');
  return [...message.replace(/\s+/g, ' ').trim()].slice(0, 160).join('');
}
