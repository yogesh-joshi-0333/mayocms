/**
 * @module services/ai/ai-http.ts
 * @description The request to the AI provider. Its address is set by an admin (Settings → AI), so it is treated like a
 * webhook address: only public https addresses by default, no redirects, and the provider's reply body is never
 * printed. A model on your own network (for example a local one) is allowed when the owner sets
 * `MAYO_AI_ALLOW_PRIVATE_URLS=1`.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import net from 'node:net';
import { isPrivateOrReservedIp } from '../plugins/plugin-http.js';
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
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw blocked('The AI provider address is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw blocked('The AI provider address must start with https://.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [host] : await (options.lookup ?? defaultLookup)(host).catch(() => [] as string[]);
  if (addresses.length === 0) throw blocked('The AI provider address could not be resolved.');
  const internal = addresses.some((a) => isPrivateOrReservedIp(a));
  if (internal && !options.allowPrivate) {
    throw blocked('The AI provider address points to a private or internal network. If that is intended (a model on your own network), set MAYO_AI_ALLOW_PRIVATE_URLS=1.');
  }
  if (url.protocol === 'http:' && !internal) throw blocked('Use https:// for an AI provider on the internet.');
  return url;
}

export function guardedAiFetch(options: AiUrlOptions & { fetchImpl?: FetchLike } = {}): FetchLike {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  return async (input, init) => {
    await assertAiUrlAllowed(input, { allowPrivate: options.allowPrivate ?? allowPrivateAiUrls(), lookup: options.lookup });
    return fetchImpl(input, { ...init, redirect: 'error' });
  };
}

/** A short, safe reason from a provider's error answer: only a JSON error message, with the key hidden. */
export function providerErrorDetail(body: string, apiKey: string | null | undefined): string {
  let message = '';
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const err = parsed.error;
    if (typeof err === 'string') message = err;
    else if (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') message = (err as { message: string }).message;
    else if (typeof parsed.message === 'string') message = parsed.message;
  } catch {
    return '';
  }
  if (apiKey) message = message.split(apiKey).join('***');
  return message.replace(/\s+/g, ' ').slice(0, 160);
}
